"use client";

import { CALLS_PAGE_NAME } from "./calls-page-name";
import { usePurchasesAllowed } from "./purchase-policy";
import {
  ArrowUpRight,
  CircleUserRound,
  Eye,
  FileText,
  FolderOpen,
  LogOut,
  Mail,
  MessageSquareWarning,
  Moon,
  MoreHorizontal,
  Palette,
  ReceiptText,
  Settings,
  ShieldCheck,
  Sun,
  Tag,
  User,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import {
  requestSalesXrayLogout,
  UploadNeedsSignOutConfirmationError,
} from "./account-navigation";
import { openBugReportFromMenu, reportShortcut } from "./bug-report/open";
import {
  setReportButtonHidden,
  useReportButtonHidden,
} from "./bug-report/report-button";
import { invalidateShellProfile, useShellProfile } from "./shell/profile-store";
import { LayoutChoice } from "./shell/layout-choice/layout-choice";
import { useUploadSession } from "./hooks/upload-session";
import { parseThemePreference } from "./lightbox/theme";
import { useTheme } from "./lightbox/theme-provider";
import { openSettings, opensInPlace } from "./settings-open";
import { useWorkspaceAccess } from "./workspace-access";
import { useCanHere } from "./workspace-role";
import { AccountAvatarImage } from "./speaker-avatar";
import styles from "./profile-menu.module.css";
import { useBackClose } from "./ui/back-close";

const SIGN_OUT_UPLOAD_WARNING = `The upload is still in progress or unconfirmed. Signing out will stop it and clear this tab’s recovery state. If the server already received it, you can find it in ${CALLS_PAGE_NAME}. Continue?`;

export { PROFILE_UPDATED_EVENT } from "./shell/profile-store";

function initials(name: string | null): string {
  if (!name) return "AC";
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("")
    .toLocaleUpperCase();
}

const THEME_CHOICES = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
] as const;

/** One compact row: the label, then Light and Dark (native radios). */
function ThemeRow() {
  const theme = useTheme();
  if (!theme) return null;
  return (
    <fieldset className={styles.themeRow}>
      <legend className={styles.themeLegend}>
        <Palette size={16} aria-hidden="true" />
        Theme
      </legend>
      <div className={styles.themeTrack}>
        {THEME_CHOICES.map(({ value, label, Icon }) => (
          <label key={value} className={styles.themeOption} title={label}>
            <input
              data-sx-feature="shell_profile_menu_sales_xray_menu_theme"
              type="radio"
              name="sales-xray-menu-theme"
              value={value}
              aria-label={label}
              checked={theme.preference === value}
              onChange={(event) =>
                theme.setPreference(parseThemePreference(event.target.value))
              }
            />
            <Icon size={15} aria-hidden="true" />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ProfileMenu({
  authenticated,
  accountHref,
  placement = "below",
  compact = false,
  variant = "header",
  pending = false,
}: {
  authenticated: boolean;
  accountHref: string;
  /** "above" opens from the account row at the foot of the rail. */
  placement?: "below" | "above";
  /** Avatar only, for the collapsed rail. */
  compact?: boolean;
  variant?: "rail" | "header";
  /** The session is still being checked: the avatar's circle, no initials. */
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Prices only for whoever pays (persona QA, 31 Oct 2026): not a seller.
  const pays = useCanHere()("billing.view") !== false;
  const purchasesAllowed = usePurchasesAllowed() && pays;
  const reportButtonHidden = useReportButtonHidden();
  // Read once the menu is open: the server has no keys to name.
  const shortcut = open ? reportShortcut() : null;
  // Back (the button, the phone's gesture or key) closes it (owner, 22 Oct).
  useBackClose(open, () => setOpen(false));
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  // Your face stays through a workspace switch (owner bugs #17, #50).
  const profile = useShellProfile(authenticated, true, true);
  const profileName = profile?.name?.trim() || null;
  const profileEmail = profile?.email?.trim() || null;
  const menu = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const signingOutRef = useRef(false);
  const access = useWorkspaceAccess();
  const upload = useUploadSession();

  const accountName = authenticated ? profileName : null;
  const accountLabel = authenticated
    ? accountName || "AC account"
    : "Guest workspace";

  useEffect(() => {
    if (!open) return;
    // A press outside only closes the menu: the click it would make on the
    // page under it is dropped (QA robot 850, 1 Nov 2026: one tap beside the
    // menu also opened Add task under it).
    const dropClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (
        !(event.target instanceof Node) ||
        menu.current?.contains(event.target)
      )
        return;
      setOpen(false);
      document.addEventListener("click", dropClick, {
        capture: true,
        once: true,
      });
      // A press that became a scroll makes no click: nothing later is dropped.
      window.setTimeout(
        () => document.removeEventListener("click", dropClick, true),
        600,
      );
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePress, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const popoverEl = menu.current?.querySelector(`.${styles.popover}`);
      if (!popoverEl) return;
      const focusable = Array.from(
        popoverEl.querySelectorAll<HTMLElement>("a, button:not([disabled])"),
      );
      if (focusable.length === 0) return;
      const currentIndex = focusable.indexOf(
        document.activeElement as HTMLElement,
      );
      if (event.key === "ArrowDown") {
        const nextIndex =
          currentIndex >= 0 && currentIndex < focusable.length - 1
            ? currentIndex + 1
            : 0;
        focusable[nextIndex]?.focus();
      } else {
        const prevIndex =
          currentIndex > 0 ? currentIndex - 1 : focusable.length - 1;
        focusable[prevIndex]?.focus();
      }
    }
  }

  async function signOut() {
    if (signingOutRef.current) return;
    const unresolved = upload?.requiresSignOutConfirmation() ?? false;
    if (unresolved && !window.confirm(SIGN_OUT_UPLOAD_WARNING)) return;
    signingOutRef.current = true;
    setSigningOut(true);
    setError("");
    try {
      await requestSalesXrayLogout(upload, unresolved);
      invalidateShellProfile();
      // Discard the mounted report, audio and client route cache after logout.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- Confirmed sign out must discard private document state.
      window.location.assign("/");
    } catch (error) {
      setError(
        error instanceof UploadNeedsSignOutConfirmationError
          ? "Check the upload and confirm sign out again."
          : "We couldn’t confirm sign out. Try again.",
      );
      setSigningOut(false);
      signingOutRef.current = false;
    }
  }

  // Until the profile arrives the avatar is an empty circle: a stand-in
  // "AC" that turned into the person's own initial flickered (19 Oct).
  const userInitials = authenticated && !profile ? "" : initials(accountName);
  const displayName = accountLabel;
  const displayEmail =
    profileEmail ||
    (authenticated ? "Private workspace" : "Sign in to analyse calls");

  return (
    <div
      ref={menu}
      className={styles.menu}
      data-placement={placement}
      data-variant={variant}
      data-compact={compact || undefined}
      data-pending={pending || undefined}
    >
      {variant === "header" ? (
        <button
          data-sx-feature="shell_profile_menu_open"
          ref={trigger}
          type="button"
          className={styles.headerTrigger}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? popoverId : undefined}
          aria-label={
            authenticated ? `Open ${displayName} menu` : "Open profile menu"
          }
          onClick={() => setOpen((value) => !value)}
        >
          <span
            className={styles.avatarInitials}
            data-empty={authenticated && !profile ? "" : undefined}
            aria-hidden="true"
          >
            {authenticated ? (
              <AccountAvatarImage
                key={profileEmail}
                photoUrl={profile?.photo_url}
              >
                {userInitials}
              </AccountAvatarImage>
            ) : (
              // A visitor has no initials: never a made-up "AC".
              <User size={15} />
            )}
          </span>
        </button>
      ) : (
        <button
          data-sx-feature="shell_profile_menu_open"
          ref={trigger}
          type="button"
          className={styles.trigger}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? popoverId : undefined}
          aria-label={
            authenticated ? `Open ${displayName} menu` : "Open profile menu"
          }
          onClick={() => setOpen((value) => !value)}
        >
          <span className={styles.avatarInitials} aria-hidden="true">
            <AccountAvatarImage
              key={profileEmail}
              photoUrl={profile?.photo_url}
            >
              {userInitials}
            </AccountAvatarImage>
          </span>
          <span className={styles.triggerCopy}>
            <strong title={displayName}>{displayName}</strong>
            <small>{displayEmail}</small>
          </span>
          <MoreHorizontal
            className={styles.moreIcon}
            size={18}
            aria-hidden="true"
          />
        </button>
      )}
      {open ? (
        // A layer over the page, named as one (QA robot 850): a dialog that
        // does not trap focus, as its links and Theme are not menu items.
        <div
          data-sx-feature="shell_profile_menu_profile_actions_dialog"
          id={popoverId}
          className={styles.popover}
          role="dialog"
          aria-modal="false"
          aria-label="Profile actions"
          onKeyDown={handleMenuKeyDown}
        >
          <div className={styles.menuHeader}>
            <span className={styles.summaryAvatar} aria-hidden="true">
              <AccountAvatarImage
                key={profileEmail}
                photoUrl={profile?.photo_url}
              >
                {userInitials}
              </AccountAvatarImage>
            </span>
            <div className={styles.menuHeaderCopy}>
              <strong className={styles.headerFullName}>
                {authenticated
                  ? accountName || "Authority Closers account"
                  : "Guest workspace"}
              </strong>
              <small className={styles.headerEmail}>{displayEmail}</small>
            </div>
          </div>
          <div className={styles.separator} role="separator" />
          <div className={styles.actions}>
            {authenticated ? (
              <Link
                data-sx-feature="shell_profile_menu_edit_my_profile"
                href="/account#profile"
                className={styles.item}
                onClick={(event) => {
                  setOpen(false);
                  if (
                    window.location.pathname !== "/account" &&
                    opensInPlace(event)
                  ) {
                    event.preventDefault();
                    // Closing Settings must return focus to a mounted control.
                    trigger.current?.focus();
                    openSettings("profile");
                  }
                }}
              >
                <CircleUserRound size={16} aria-hidden="true" />
                {/* Owner, 19 Nov 2026: "I don't see the edit option for my profile". */}
                <span>Edit my profile</span>
              </Link>
            ) : null}
            {authenticated ? (
              <Link
                data-sx-feature="shell_profile_menu_settings"
                href={accountHref}
                className={styles.item}
                onClick={(event) => {
                  setOpen(false);
                  // Settings float over the current screen, except on /account.
                  if (
                    accountHref === "/account" &&
                    window.location.pathname !== "/account" &&
                    opensInPlace(event)
                  ) {
                    event.preventDefault();
                    openSettings();
                  }
                }}
              >
                <Settings size={16} aria-hidden="true" />
                <span>Settings</span>
              </Link>
            ) : access?.requestAccountSignIn ? (
              <button
                data-sx-feature="shell_profile_menu_sign_in"
                type="button"
                className={styles.item}
                onClick={() => {
                  setOpen(false);
                  access.requestAccountSignIn?.();
                }}
              >
                <User size={16} aria-hidden="true" />
                <span>Sign in</span>
              </button>
            ) : (
              <Link
                data-sx-feature="shell_profile_menu_sign_in"
                href="/login"
                className={styles.item}
                onClick={() => setOpen(false)}
              >
                <User size={16} aria-hidden="true" />
                <span>Sign in</span>
              </Link>
            )}
            <Link
              data-sx-feature="shell_profile_menu_calls_open"
              href="/analysis/calls"
              className={styles.item}
              onClick={() => setOpen(false)}
            >
              <FolderOpen size={16} aria-hidden="true" />
              <span>{CALLS_PAGE_NAME}</span>
            </Link>
            <ThemeRow />
            {/* Computers only (it draws nothing below 900 px): Classic or New. */}
            <LayoutChoice variant="menu" onPicked={() => setOpen(false)} />
          </div>
          <div className={styles.separator} role="separator" />
          <p className={styles.groupLabel}>Help</p>
          <div className={styles.actions}>
            {/* In plain sight (orchestrator for the owner, 31 Oct 2026). */}
            <button
              data-sx-feature="shell_profile_menu_report_a_problem"
              type="button"
              className={styles.item}
              onClick={() => {
                setOpen(false);
                openBugReportFromMenu();
              }}
            >
              <MessageSquareWarning size={16} aria-hidden="true" />
              <span>Report a problem</span>
              {shortcut ? (
                <kbd className={styles.shortcut}>{shortcut.label}</kbd>
              ) : null}
            </button>
            {reportButtonHidden ? (
              <button
                data-sx-feature="shell_profile_menu_show_the_report_button"
                type="button"
                className={styles.item}
                onClick={() => {
                  setOpen(false);
                  setReportButtonHidden(false);
                }}
              >
                <Eye size={16} aria-hidden="true" />
                <span>Show the report button</span>
              </button>
            ) : null}
            <a
              data-sx-feature="shell_profile_menu_email_the_ac_team"
              href="mailto:admin@authorityclosers.com?subject=Sales%20Xray%20help"
              className={styles.item}
              onClick={() => setOpen(false)}
            >
              <Mail size={16} aria-hidden="true" />
              <span>Email the AC team</span>
            </a>
            {purchasesAllowed ? (
              <Link
                data-sx-feature="shell_profile_menu_pricing"
                href="/pricing"
                className={styles.item}
                onClick={() => setOpen(false)}
              >
                <Tag size={16} aria-hidden="true" />
                <span>Pricing</span>
              </Link>
            ) : null}

            <a
              data-sx-feature="shell_profile_menu_privacy"
              href="/privacy"
              target="_blank"
              rel="noreferrer"
              className={styles.item}
              onClick={() => setOpen(false)}
            >
              <ShieldCheck size={16} aria-hidden="true" />
              <span>Privacy</span>
              <ArrowUpRight
                size={14}
                aria-hidden="true"
                className={styles.external}
              />
            </a>
            <a
              data-sx-feature="shell_profile_menu_terms"
              href="/terms"
              target="_blank"
              rel="noreferrer"
              className={styles.item}
              onClick={() => setOpen(false)}
            >
              <FileText size={16} aria-hidden="true" />
              <span>Terms</span>
              <ArrowUpRight
                size={14}
                aria-hidden="true"
                className={styles.external}
              />
            </a>
            <Link
              data-sx-feature="shell_profile_menu_refunds"
              href="/refunds"
              className={styles.item}
              onClick={() => setOpen(false)}
            >
              <ReceiptText size={16} aria-hidden="true" />
              <span>Refunds</span>
            </Link>
          </div>
          {authenticated ? (
            <>
              <div className={styles.separator} role="separator" />
              <div className={styles.actions}>
                <button
                  data-sx-feature="shell_profile_menu_sign_out"
                  type="button"
                  className={`${styles.item} ${styles.signOut}`}
                  disabled={signingOut}
                  onClick={() => void signOut()}
                >
                  <LogOut size={16} aria-hidden="true" />
                  <span>{signingOut ? "Signing out…" : "Sign out"}</span>
                </button>
              </div>
            </>
          ) : null}
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
