"use client";

/**
 * You: the account menu (design system v2; the new map, owner, 22 Oct 2026:
 * "Approved: the new map"). There is no More tab: on phones your face in the
 * top bar opens this sheet, which follows the finger and closes on a swipe
 * down. Computers (the gear in the rail): a glass card beside the rail.
 *
 * It lists only what a person needs, in this order:
 * 1. who is signed in, with Log out one tap away (owner, 17 Oct);
 * 2. for the organisation's owners and admins, its settings (Who gets new
 *    leads, All company settings, Team & roles), on computers too (IA-fix
 *    R7, 11 Dec 2026); phones: your settings (Profile, Selling,
 *    Notifications): each two taps from anywhere;
 * 3. phones: the way to the workspace sheet, then the pages that are not
 *    tabs;
 * 4. computers: Edit my profile first (UX research 11 Dec, R5: changing your
 *    name or photo took 4 clicks), then the layout, Classic or New (owner,
 *    11 Dec 2026), with "Back to classic" while the new one is on;
 * 5. Settings, Plan & usage, What's new, Help & support;
 * 6. the phone app download (website only) and the first-call guide.
 */
import {
  Banknote,
  BarChart3,
  Bell,
  Bug,
  Building2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Compass,
  GraduationCap,
  LifeBuoy,
  LineChart,
  Megaphone,
  ListChecks,
  LogOut,
  MailOpen,
  Pencil,
  Percent,
  Moon,
  PhoneCall,
  Rows3,
  Settings2,
  Smartphone,
  Sparkles,
  Store,
  MapPinned,
  Sun,
  UserRound,
  Users,
  UsersRound,
  Tag,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import type { Allowance } from "../acquisition-client";
import { useSalesXraySignOut } from "../account-navigation";
import { openBugReportFromMenu, reportShortcut } from "../bug-report/open";
import { UpdateRating } from "../feedback/update-rating";
import { useFirstCallGuideSwitch } from "../guide-toggle";
import { phoneCallsOpener, useInApp } from "../in-app-client";
import { inPhoneApp } from "../leads/native-phone";
import { openPhoneSetup } from "../leads/phone-onboarding";
import { useTheme } from "../lightbox/theme-provider";
import {
  ANDROID_DOWNLOAD_READY,
  PHONE_APP_HREF,
} from "../leads/phone-app-flag";
import { notify } from "../notice-center";
import { plainPath } from "../plain-path";
import { AccountAvatarImage } from "../speaker-avatar";
import { sectionById } from "../settings/settings-sections";
import {
  LEAD_SPLIT_HREF,
  SPLIT_LINE_UNKNOWN,
  useLeadSplitLine,
} from "../settings/lead-split-line";
import { Address } from "../ui/address";
import { ActionList, ActionRow } from "../ui/kit";
import { Sheet, SHEET_PHONE_QUERY } from "../ui/sheet";
import { useShellUpdates } from "./updates-store";
import { useTestCompanies } from "../companies/my-companies";
import { TestMark } from "../welcome/start/test-mark";
import {
  WorkspaceTile,
  workspaceLine,
  workspaceName,
  workspaceShortLine,
  type PickerWorkspace,
} from "./workspace-picker";
import { LayoutChoice } from "./layout-choice/layout-choice";
import { accountInitials } from "./account-initials";
import { profileDetails } from "../settings/profile-details-client";
import { useBranding } from "./branding-store";
import { PhotoPicker } from "./photo-picker";
import { BannerPicker, ProfileBanner, shownBanner } from "./profile-banner";
import { bannerOf, type ProfileBannerChoice } from "./profile-banner-client";
import {
  invalidateShellProfile,
  PROFILE_UPDATED_EVENT,
  useShellProfile,
} from "./profile-store";
import knob from "../ui/knob.module.css";
import styles from "./settings-menu.module.css";
import { useBackClose } from "../ui/back-close";
import { CAMPAIGNS_HREF } from "../campaigns/campaigns-href";
import { LEAKAGE_HREF, LeakyPipe } from "../leakage/leaky-pipe";
import { useMapDoor } from "../map/map-door";
import { MAP_HREF } from "../map/map-href";
import { MARKET_HREF, useMarketOn } from "../market/market-on";
import { useCanHere } from "../workspace-role";

type View = "main" | "news" | "banner";

/** The badge follows the account's canonical receipt count. */
export function useUnseenNews(authenticated = true, enabled = true): number {
  return useShellUpdates(authenticated, enabled).unseen_count;
}

const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

// The frame shows initials before this menu's code loads (shell/quiet.ts).
export { accountInitials };

const noSubscription = () => () => {};
const subscribePhone = (change: () => void) => {
  const query = window.matchMedia?.(SHEET_PHONE_QUERY);
  query?.addEventListener?.("change", change);
  return () => query?.removeEventListener?.("change", change);
};
const isPhone = () => window.matchMedia?.(SHEET_PHONE_QUERY).matches === true;

function Row({
  icon,
  label,
  value,
  badge,
  href,
  checked,
  shortcut,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  value?: string;
  badge?: string;
  /** A computer's keyboard shortcut, drawn after the label (kept out of its text). */
  shortcut?: { label: string; keys: string } | null;
  /** A page: a link that closes the menu. */
  href?: string;
  /** Renders the row as an on/off switch. */
  checked?: boolean;
  onClick?: () => void;
}) {
  const inside = (
    <>
      <span className={styles.rowIcon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.rowLabel}>{label}</span>
      {badge ? <span className={styles.badge}>{badge}</span> : null}
      {value ? <span className={styles.rowValue}>{value}</span> : null}
      {shortcut ? (
        <span
          className={styles.shortcut}
          data-shortcut={shortcut.label}
          aria-hidden="true"
        />
      ) : null}
      {checked !== undefined ? (
        <span className={knob.knob} data-on={checked || undefined} />
      ) : (
        <ChevronRight size={16} className={styles.chev} aria-hidden="true" />
      )}
    </>
  );
  if (href)
    return (
      <Link
        data-sx-feature="shell_settings_menu_click"
        href={href}
        className={styles.row}
        onClick={onClick}
      >
        {inside}
      </Link>
    );
  return (
    <button
      data-sx-feature="shell_settings_menu_click"
      type="button"
      className={styles.row}
      onClick={onClick}
      aria-keyshortcuts={shortcut?.keys}
      {...(checked === undefined
        ? {}
        : { role: "switch", "aria-checked": checked })}
    >
      {inside}
    </button>
  );
}

/** How the split stands, short, for a phone's row; nothing while unknown. */
function shortSplit(line: string | null | undefined) {
  if (!line || line === SPLIT_LINE_UNKNOWN) return undefined;
  return line.replace(/^(Percent split is off):.*$/, "$1");
}

export function SettingsMenu({
  open,
  anchorRef,
  onClose,
  name,
  email,
  photoUrl,
  roleLine = null,
  organisation = false,
  insights = false,
  workspaces = [],
  currentWorkspaceId = null,
  onOpenWorkspaces,
  invitesWaiting = 0,
  canCreateOrganisation = false,
  initialView = "main",
}: {
  initialView?: View;
  /** An organisation is selected: phones reach its page from here. */
  organisation?: boolean;
  /** The selected organisation's owner or admin: phones reach Insights here. */
  insights?: boolean;
  /** Where your calls live. */
  workspaces?: readonly PickerWorkspace[];
  currentWorkspaceId?: string | null;
  /** Opens the workspace sheet; phones only (computers use the sidebar). */
  onOpenWorkspaces?: () => void;
  /** Invitations waiting for you: one row to the Invitations page. */
  invitesWaiting?: number;
  /** The workspace sheet offers a new organisation: its row stays with one
   *  workspace. */
  canCreateOrganisation?: boolean;
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  name: string | null;
  email: string | null;
  photoUrl?: string | null;
  /** Your role in this business ("Sales manager · Bright Homes"), shown on
   *  computers under your email (owner, 10 Dec 2026). */
  roleLine?: string | null;
  /** Not shown: end users never see minutes (owner, 19 Oct 2026). */
  allowance?: Allowance | null;
}) {
  const tests = useTestCompanies(open);
  const [view, setView] = useState<View>(initialView);
  // Each opening starts at the view the opener asked for.
  const [photo, setPhoto] = useState(false);
  const [chosenPhoto, setChosenPhoto] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setView(initialView);
      setPhoto(false);
      setChosenPhoto(null);
    }
  }
  const phone = useSyncExternalStore(subscribePhone, isPhone, () => false);
  const theme = useTheme();
  // Phones: the sheet closes on Back by itself; computers: the card does.
  useBackClose(open && !phone, onClose);
  // What's new and the banners open over You: Back returns to You first, and
  // only then leaves the menu. Opened straight at one of them, Back leaves.
  useBackClose(open && view !== "main" && view !== initialView, () =>
    setView("main"),
  );
  const [place, setPlace] = useState<{ left: number; bottom: number } | null>(
    null,
  );
  const card = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // The organisation's logo: the branding read has the current one, which the
  // workspace list may not carry (owner, 18 Dec 2026: its icon must show).
  const branding = useBranding(open && organisation);
  const profile = useShellProfile(true, open && phone, true);
  const banner = bannerOf(profile);
  // The photo just chosen shows at once; else the saved one, by its own
  // address, so a changed photo never shows the old picture.
  const face = chosenPhoto ?? (profile && profileDetails(profile).avatarUrl);
  const [badFace, setBadFace] = useState<string | null>(null);
  const closePhoto = useCallback(() => setPhoto(false), []);
  // A banner just tapped shows at once, while it is being saved.
  const [tapped, setTapped] = useState<ProfileBannerChoice | null>(null);
  const bannerNow = tapped ?? banner;
  // Read only while open: the menu stays mounted (so its sheet can slide
  // away), and a closed menu must not ask the server for anything.
  const updates = useShellUpdates(true, open);
  const { markSeen } = updates;
  const unseen = updates.unseen_count;
  const displayedKeys = useMemo(
    () => updates.notes.filter((note) => !note.seen).map((note) => note.key),
    [updates.notes],
  );
  const guide = useFirstCallGuideSwitch();
  const pathname = plainPath(usePathname() ?? "/");
  const inApp = useInApp();
  // Plan & usage only for whoever pays (persona QA, 31 Oct 2026: a seller saw
  // prices and Top up); hidden while your role is unknown.
  const pays = useCanHere()("billing.view") === true;
  // Who gets new leads, one tap from the sheet for whoever may manage leads
  // (v1.94, owner 22 Nov 2026); read only while the menu is open. A
  // computer's card has it too (IA-fix R7, 11 Dec 2026).
  const managesLeads = useCanHere()("leads.manage") === true && organisation;
  // Revenue leakage counts everybody's leads: for those who see the team.
  const seesTeam = useCanHere()("team.view") === true && organisation;
  // What customers still have to pay: whoever works leads, or reads them.
  const worksLeads = useCanHere()("leads.work") === true && organisation;
  const mapOn = useMapDoor();
  const marketOn = useMarketOn();
  const splitNote = useLeadSplitLine(open && managesLeads);
  // The phone app's own setup checklist (calls, alerts, recordings), once its
  // first run has taken the bar off Leads (owner, 19 Oct). Read after
  // hydration, so the first paint matches the server's.
  const phoneApp = useSyncExternalStore(
    noSubscription,
    inPhoneApp,
    () => false,
  );
  const { signOut, signingOut, error: signOutError } = useSalesXraySignOut();

  // A sign out that could not be confirmed says so in the corner.
  useEffect(() => {
    if (!signOutError) return;
    notify({
      id: "sign-out",
      tone: "error",
      title: "Couldn’t log out",
      message: signOutError,
      action: { label: "Try again", run: () => void signOut() },
    });
    // signOut is recreated each render; the message is what changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signOutError]);

  // Computers: the card sits beside the gear, inside the window.
  useLayoutEffect(() => {
    if (!open || phone) return;
    const measure = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      const width = Math.min(320, window.innerWidth - 16);
      const visible = Boolean(
        rect &&
          rect.width > 0 &&
          rect.height > 0 &&
          rect.right > 0 &&
          rect.left < window.innerWidth &&
          rect.bottom > 0 &&
          rect.top < window.innerHeight,
      );
      if (!rect || !visible) {
        setPlace({
          left: Math.max(8, Math.round((window.innerWidth - width) / 2)),
          bottom: 16,
        });
        return;
      }
      const right = rect.right + 10;
      const left =
        right + width <= window.innerWidth - 8
          ? right
          : Math.max(8, rect.left - width - 10);
      setPlace({
        left: Math.round(left),
        bottom: Math.max(8, Math.round(window.innerHeight - rect.bottom)),
      });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [anchorRef, open, phone]);

  useEffect(() => {
    if (!open || phone) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !card.current?.contains(target) &&
        !anchorRef.current?.contains(target)
      )
        onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      onClose();
      anchorRef.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    // Focus starts on the first item, never on Log out.
    [...(card.current?.querySelectorAll<HTMLElement>("button, a[href]") ?? [])]
      .find((item) => !item.hasAttribute("data-log-out"))
      ?.focus();
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [anchorRef, onClose, open, phone]);

  // Another view starts at its own top.
  useLayoutEffect(() => {
    let box = body.current?.parentElement ?? null;
    while (box && box.scrollTop === 0) box = box.parentElement;
    if (box && box !== document.documentElement) box.scrollTop = 0;
  }, [view]);

  useEffect(() => {
    if (open && view === "news" && displayedKeys.length)
      void markSeen(displayedKeys).catch(() => {});
  }, [open, view, displayedKeys, markSeen]);

  if (typeof document === "undefined") return null;

  // Phones: the pages that are not tabs, one tap each (computers have them
  // in the rail).
  const openPhoneCalls = inApp ? phoneCallsOpener() : null;
  const goTo = [
    // Owner, 23 Oct 2026: "All leads one tap from anywhere".
    ...(organisation
      ? [
          {
            href: "/leads?tab=all&stage=open",
            label: "All leads",
            icon: <Rows3 size={20} />,
          },
        ]
      : []),
    ...(worksLeads || seesTeam
      ? [
          {
            href: "/leads/money",
            label: "Money to collect",
            icon: <Banknote size={20} />,
          },
          {
            href: "/leads/products",
            label: "Products",
            icon: <Tag size={20} />,
          },
        ]
      : []),
    { href: "/prospects", label: "Prospects", icon: <Users size={20} /> },
    { href: "/coaching", label: "Coaching", icon: <GraduationCap size={20} /> },
    // Every kind of report in one place (owner, 25 Oct 2026).
    { href: "/reports", label: "Results", icon: <LineChart size={20} /> },
    ...(seesTeam
      ? [
          {
            href: LEAKAGE_HREF,
            label: "Revenue leakage",
            icon: <LeakyPipe size={20} />,
          },
        ]
      : []),
    ...(managesLeads
      ? [
          {
            href: CAMPAIGNS_HREF,
            label: "Campaigns",
            icon: <Megaphone size={20} />,
          },
        ]
      : []),
    ...(organisation && mapOn
      ? [
          {
            href: MAP_HREF,
            label: "Map",
            icon: <MapPinned size={20} />,
          },
        ]
      : []),
    ...(seesTeam && marketOn
      ? [
          {
            href: MARKET_HREF,
            label: "Your market",
            icon: <Store size={20} />,
          },
        ]
      : []),
    ...(organisation && insights
      ? [
          {
            href: "/organisation/insights",
            label: "Insights",
            icon: <BarChart3 size={20} />,
          },
        ]
      : []),
  ];
  const under = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);
  // The most exact row is the lit one: Revenue leakage, not Results over it.
  const here = (href: string) =>
    pathname === href ||
    (href !== "/organisation" &&
      under(href) &&
      !goTo.some(
        (item) => item.href.startsWith(`${href}/`) && under(item.href),
      ));

  // Your settings and, for owners and admins, the organisation's: the
  // sections' own names and hints (settings/settings-sections.ts).
  const yours = (
    [
      ["profile", <UserRound key="i" size={18} />],
      ["selling", <PhoneCall key="i" size={18} />],
      ["notifications", <Bell key="i" size={18} />],
    ] as const
  ).map(([id, icon]) => ({
    ...sectionById(id),
    // Owner, 19 Nov 2026: "I don't see the edit option for my profile".
    ...(id === "profile"
      ? {
          label: "Edit my profile",
        }
      : {}),
    href: `/settings/${id}`,
    icon,
  }));
  const dark = theme?.resolved === "dark";
  const currentWorkspace =
    workspaces.find(
      (workspace) =>
        workspace.tenant_id === currentWorkspaceId &&
        workspace.kind !== "personal",
    ) ?? null;

  const canSwitch = Boolean(onOpenWorkspaces) && workspaces.length > 1;

  const goToNav = (
    <nav className={styles.goTo} aria-label="More pages">
      {goTo.map((item) => (
        <Link
          data-sx-feature="shell_settings_menu_close"
          key={item.href}
          href={item.href}
          className={styles.tile}
          aria-current={here(item.href) ? "page" : undefined}
          onClick={onClose}
        >
          <span aria-hidden="true">{item.icon}</span>
          {item.label}
          <ChevronRight className={styles.tileEnd} aria-hidden="true" />
        </Link>
      ))}
      {openPhoneCalls ? (
        <button
          data-sx-feature="shell_settings_menu_calls_on_this_phone"
          type="button"
          className={styles.tile}
          onClick={() => {
            onClose();
            openPhoneCalls();
          }}
        >
          <span aria-hidden="true">
            <Smartphone size={20} />
          </span>
          Calls on this phone
          <ChevronRight className={styles.tileEnd} aria-hidden="true" />
        </button>
      ) : null}
      {phoneApp ? (
        <button
          data-sx-feature="shell_settings_menu_phone_setup"
          type="button"
          className={styles.tile}
          onClick={() => {
            onClose();
            openPhoneSetup();
          }}
        >
          <span aria-hidden="true">
            <ListChecks size={20} />
          </span>
          Phone setup
          <ChevronRight className={styles.tileEnd} aria-hidden="true" />
        </button>
      ) : null}
    </nav>
  );

  const main = (
    <>
      {/* Who you are, then three equal quick buttons (owner, live bench,
          11 Dec 2026: the theme and Report a bug "immediately", and Log out
          lined up, not hanging under the name). Log out stays one tap away
          (owner, 17 Oct). */}
      <div className={styles.who} data-quick={phone ? "" : undefined}>
        <span className={styles.whoTop}>
          {phone ? (
            <>
              <span
                className={styles.banner}
                data-none={shownBanner(bannerNow) ? undefined : ""}
              >
                <ProfileBanner choice={bannerNow} />
                <button
                  type="button"
                  data-sx-feature="shell_settings_menu_banner"
                  className={styles.bannerEdit}
                  aria-label="Change your banner"
                  onClick={() => setView("banner")}
                >
                  <Pencil size={14} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </span>
              <button
                type="button"
                className={styles.avatar}
                data-sx-feature="shell_settings_menu_photo"
                aria-label="Change your photo"
                aria-haspopup="dialog"
                aria-expanded={photo}
                onClick={() => setPhoto(true)}
              >
                {face && face !== badFace ? (
                  // eslint-disable-next-line @next/next/no-img-element -- The private photo, read with the signed-in session.
                  <img
                    className="account-avatar-image"
                    src={face}
                    alt=""
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setBadFace(face)}
                  />
                ) : (
                  <AccountAvatarImage
                    key={email}
                    photoUrl={profile ? null : photoUrl}
                  >
                    {accountInitials(name, email) || <UserRound size={20} />}
                  </AccountAvatarImage>
                )}
              </button>
            </>
          ) : (
            <span className={styles.avatar} aria-hidden="true">
              <AccountAvatarImage key={email} photoUrl={photoUrl}>
                {accountInitials(name, email) || <UserRound size={20} />}
              </AccountAvatarImage>
            </span>
          )}
          <span className={styles.whoText}>
            <b>{name || "Your account"}</b>
            {email ? (
              <small>
                <Address value={email} />
              </small>
            ) : null}
            {roleLine && !phone ? (
              <small data-role-line="">{roleLine}</small>
            ) : null}
          </span>
        </span>
        {phone && theme ? (
          <button
            data-sx-feature="shell_settings_menu_quick"
            type="button"
            className={styles.quick}
            aria-label={dark ? "Switch to light" : "Switch to dark"}
            onClick={() => theme.setPreference(dark ? "light" : "dark")}
          >
            {dark ? (
              <Sun size={18} aria-hidden="true" />
            ) : (
              <Moon size={18} aria-hidden="true" />
            )}
            <span>{dark ? "Light" : "Dark"}</span>
          </button>
        ) : null}
        {phone ? (
          <button
            data-sx-feature="shell_settings_menu_report_a_bug"
            type="button"
            className={styles.quick}
            onClick={() => {
              // Before the sheet starts closing: the picture leaves it out.
              openBugReportFromMenu();
              onClose();
            }}
          >
            <Bug size={18} aria-hidden="true" />
            <span>Report a bug</span>
          </button>
        ) : null}
        <button
          data-sx-feature="shell_settings_menu_sign_out"
          type="button"
          className={styles.logOut}
          data-log-out=""
          onClick={() => void signOut()}
          disabled={signingOut}
        >
          <LogOut size={18} aria-hidden="true" />
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
        {/* Over the card, from your face down; last, so nothing covers it. */}
        {phone ? (
          <PhotoPicker
            open={photo && open}
            onClose={closePhoto}
            profile={profile}
            onPreview={setChosenPhoto}
            className={styles.photo}
          />
        ) : null}
      </div>

      {/* The organisation's rows, on a phone and (IA-fix R7, 11 Dec 2026:
          a new admin's settings jobs went gear → Settings → a group → a
          section) on a computer too, the same rows in the same order. */}
      {organisation && (insights || managesLeads) ? (
        <section className={styles.group} aria-label="Organisation settings">
          <h3 className={styles.heading}>Organisation</h3>
          <ActionList label="Organisation settings">
            {/* The organisation as itself: its logo or initials and its
                name (owner, 11 Dec 2026: "Organisation" said nothing). */}
            {insights && currentWorkspace ? (
              <li className={styles.orgItem}>
                <Link
                  data-sx-feature="shell_settings_menu_organisation_open"
                  href="/settings/organisation"
                  className={styles.orgCard}
                  onClick={onClose}
                >
                  <WorkspaceTile
                    workspace={currentWorkspace}
                    logoUrl={
                      (branding?.tenantId === currentWorkspace.tenant_id
                        ? branding.logoUrl
                        : null) ??
                      currentWorkspace.logo_url ??
                      null
                    }
                    size="lg"
                  />
                  <span className={styles.orgCopy}>
                    <b>{workspaceName(currentWorkspace)}</b>
                    <small>
                      {tests.has(currentWorkspace.tenant_id) ? (
                        <TestMark />
                      ) : null}
                      {phone
                        ? workspaceShortLine(currentWorkspace)
                        : workspaceLine(currentWorkspace)}
                    </small>
                  </span>
                  <ChevronRight
                    size={18}
                    className={styles.orgGo}
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ) : null}
            {/* The organisation first, as the list's head; who gets new
                leads under it with the other organisation rows (owner, 15
                Dec 2026: the rows' starts and icons didn't line up). */}
            {managesLeads ? (
              <ActionRow
                data-sx-feature="shell_settings_menu_who_gets_new_leads"
                icon={<Percent size={18} />}
                title="Who gets new leads"
                // A phone says how it stands: "Percent split is off".
                note={
                  phone
                    ? shortSplit(splitNote)
                    : (splitNote ?? SPLIT_LINE_UNKNOWN)
                }
                href={LEAD_SPLIT_HREF}
                onClick={onClose}
              />
            ) : null}
            {insights ? (
              <ActionRow
                data-sx-feature="shell_settings_menu_close"
                icon={<UsersRound size={18} />}
                title={sectionById("team").label}
                note={phone ? undefined : sectionById("team").hint}
                href="/settings/team"
                onClick={onClose}
              />
            ) : null}
          </ActionList>
        </section>
      ) : null}

      {phone ? (
        <section className={styles.group} aria-label="Your settings">
          <h3 className={styles.heading}>You</h3>
          <ActionList label="Your settings">
            {yours.map((item) => (
              <ActionRow
                data-sx-feature="shell_settings_menu_close"
                key={item.href}
                icon={item.icon}
                title={item.label}
                href={item.href}
                onClick={onClose}
              />
            ))}
            {/* All of them, yours and the organisation's: the last of your
                rows, where it was the first line under the workspaces. */}
            <ActionRow
              data-sx-feature="shell_settings_menu_close"
              icon={<Settings2 size={18} />}
              title="Settings"
              href="/settings"
              onClick={onClose}
            />
            {/* Where you work has one place, the sheet the company's name in
                the top bar opens (25 Dec 2026): this row leads there too. */}
            {canSwitch || (onOpenWorkspaces && canCreateOrganisation) ? (
              <ActionRow
                data-sx-feature="shell_settings_menu_switch_workspace"
                icon={<Building2 size={20} />}
                title={canSwitch ? "Switch workspace" : "Workspace"}
                onClick={() => {
                  onClose();
                  onOpenWorkspaces?.();
                }}
              />
            ) : null}
            {invitesWaiting > 0 ? (
              <ActionRow
                data-sx-feature="shell_settings_menu_invitations"
                icon={<MailOpen size={20} />}
                title="Invitations"
                end={String(invitesWaiting)}
                href="/organisation/invites"
                onClick={onClose}
              />
            ) : null}
          </ActionList>
        </section>
      ) : null}

      {phone ? goToNav : null}

      {/* Computers, both layouts: your name and photo one click from You
          (UX research 11 Dec, R5: it took 4 clicks; phones have it under
          You already). One line, so the row stays short. */}
      {phone ? null : (
        <div className={styles.list}>
          <Row
            icon={<UserRound size={17} />}
            label="Edit my profile"
            href="/settings/profile"
            onClick={onClose}
          />
        </div>
      )}

      {/* Computers only (it draws nothing below 900 px): Classic or New. */}
      {phone ? null : <LayoutChoice variant="menu" onPicked={onClose} />}

      <div className={styles.list}>
        {phone ? null : (
          <Row
            icon={<Settings2 size={17} />}
            label="Settings"
            href="/settings"
            onClick={onClose}
          />
        )}
        {pays ? (
          <Row
            icon={<Clock3 size={17} />}
            label="Plan & usage"
            href="/settings/plan"
            onClick={onClose}
          />
        ) : null}
        <Row
          icon={<Sparkles size={17} />}
          label="What's new"
          badge={unseen > 0 ? `${unseen} new` : undefined}
          onClick={() => setView("news")}
        />
        {/* On a phone, Report a bug sits in the top row (owner, 11 Dec 2026);
            a computer keeps this row and its shortcut (owner, 23 Oct 2026). */}
        {phone ? null : (
          <Row
            icon={<Bug size={17} />}
            label="Report a problem"
            shortcut={reportShortcut()}
            onClick={() => {
              // Before the sheet starts closing: the picture leaves it out.
              openBugReportFromMenu();
              onClose();
            }}
          />
        )}
        <Row
          icon={<LifeBuoy size={17} />}
          label="Help & support"
          href="/settings/help"
          onClick={onClose}
        />
      </div>

      {(ANDROID_DOWNLOAD_READY && !inApp) || guide ? (
        <div className={styles.list}>
          {/* The phone app lives here, not in the Leads header (owner,
              18 Oct), and only once its download is on. */}
          {ANDROID_DOWNLOAD_READY && !inApp ? (
            <Row
              icon={<Smartphone size={17} />}
              label="Phone app"
              href={PHONE_APP_HREF}
              onClick={onClose}
            />
          ) : null}
          {guide ? (
            <Row
              icon={<Compass size={17} />}
              label="First call guide"
              checked={guide.on}
              onClick={() => {
                guide.set(!guide.on);
                // Turning it on closes the menu so the guide is in view.
                if (!guide.on) onClose();
              }}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );

  const news = (
    <>
      <button
        data-sx-feature="shell_settings_menu_view"
        type="button"
        className={styles.back}
        onClick={() => setView("main")}
      >
        <ChevronLeft size={16} aria-hidden="true" />
        What&apos;s new
      </button>
      {!updates.notes.length ? (
        <p className={styles.note}>
          {updates.status === "error"
            ? "Updates could not load. Try again when you return."
            : updates.status === "loading"
              ? "Loading updates…"
              : "You're up to date."}
        </p>
      ) : null}
      <ol className={styles.news}>
        {updates.notes.map((entry, index) => (
          <li key={entry.key} style={{ animationDelay: `${index * 50}ms` }}>
            <time dateTime={entry.date}>
              {DAY.format(new Date(`${entry.date}T00:00:00Z`))}
            </time>
            <b>
              {entry.title}
              {entry.draft ? <span className={styles.draft}>Draft</span> : null}
              {!entry.seen ? (
                <span className={styles.dot} aria-label="New" />
              ) : null}
            </b>
            <ul>
              {entry.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            {/* Reviews engine: a one-tap rating of the newest update. */}
            {index === 0 && !entry.draft ? (
              <UpdateRating update={entry.key} />
            ) : null}
          </li>
        ))}
      </ol>
    </>
  );

  const content = (
    <div key={view} ref={body} className={styles.view}>
      {view === "main" ? (
        main
      ) : view === "news" ? (
        news
      ) : (
        <BannerPicker
          choice={bannerNow}
          onChoose={setTapped}
          onSaved={() => {
            invalidateShellProfile();
            window.dispatchEvent(new Event(PROFILE_UPDATED_EVENT));
          }}
          onBack={() => setView("main")}
        />
      )}
    </div>
  );

  if (phone)
    return (
      <Sheet
        data-sx-feature="shell_settings_menu_you_sheet"
        open={open}
        onClose={onClose}
        title="You"
        hideTitle
        closeButton={false}
        className={styles.sheet}
      >
        {content}
      </Sheet>
    );

  if (!open) return null;
  return createPortal(
    <div
      data-sx-feature="shell_settings_account_menu_dialog"
      ref={card}
      className={styles.card}
      role="dialog"
      aria-label="Account menu"
      style={
        place
          ? ({
              "--card-left": `${place.left}px`,
              "--card-bottom": `${place.bottom}px`,
            } as CSSProperties)
          : undefined
      }
    >
      {content}
    </div>,
    document.body,
  );
}
