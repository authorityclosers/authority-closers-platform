"use client";

import { ChevronsUpDown, LogIn } from "lucide-react";
import Link from "next/link";
import {
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type RefObject,
} from "react";
import { useTestCompanies } from "../companies/my-companies";
import type { PendingInvite } from "../organisation/organisation-api";
import type { SalesXrayWorkspace } from "../sales-xray-workspaces";
import { TestMark } from "../welcome/start/test-mark";
import type { Branding } from "./branding-store";
import {
  WorkspacePicker,
  WorkspaceTile,
  workspaceShortLine,
  workspaceName,
  type PickerWorkspace,
} from "./workspace-picker";
import styles from "./workspace-switcher.module.css";

type Workspace = SalesXrayWorkspace;

/** The list's width on a computer: whole names, not the sidebar's width. */
export const MENU_WIDTH = 340;
const EDGE = 8;

/**
 * Where the list goes: under the switcher, at most MENU_WIDTH wide, never
 * past the window's edges, as tall as the window leaves below it.
 */
export function menuPlace(
  anchor: { left: number; bottom: number },
  view: { width: number; height: number },
) {
  const width = Math.min(MENU_WIDTH, view.width - 2 * EDGE);
  const left = Math.max(EDGE, Math.min(anchor.left, view.width - width - EDGE));
  const top = anchor.bottom + 6;
  return {
    top,
    left,
    width,
    maxHeight: Math.max(160, view.height - top - EDGE),
  };
}

/**
 * The sidebar's switcher (design system v2): the current workspace, what it
 * is and your role, and one click to the list (workspace-picker.tsx):
 * others one tap away, invitations, and Create apart.
 */
export function WorkspaceSwitcher({
  workspaces,
  currentId,
  picked = null,
  personName,
  personPhotoUrl = null,
  personEmail = null,
  branding = null,
  inHomeBar = false,
  pending,
  open,
  setOpen,
  containerRef,
  onSelect,
  invites = [],
  joining = null,
  onJoin,
  onCreate,
}: {
  workspaces: readonly Workspace[];
  currentId: string | null;
  /** A workspace just tapped: named at once, ticked in the list where it is. */
  picked?: string | null;
  personName: string | null;
  personPhotoUrl?: string | null;
  personEmail?: string | null;
  /** The selected workspace's logo, when it has one. */
  branding?: Branding | null;
  inHomeBar?: boolean;
  pending: boolean;
  open: boolean;
  setOpen: (next: boolean) => void;
  containerRef: RefObject<HTMLDivElement | null>;
  onSelect: (tenantId: string) => void;
  /** Invitations waiting for you; each joins in one step. */
  invites?: readonly PendingInvite[];
  /** The invitation being accepted now. */
  joining?: string | null;
  onJoin?: (invite: PendingInvite) => void;
  /** Offered only where the server can create organisations. */
  onCreate?: () => void;
}) {
  const current =
    workspaces.find(
      (workspace) => workspace.tenant_id === (picked ?? currentId),
    ) ??
    workspaces[0] ??
    null;
  const tests = useTestCompanies();
  const you = personName || "Your account";
  const shown: PickerWorkspace = current ?? {
    tenant_id: "",
    kind: "personal",
    name: you,
  };
  const title = current?.name ?? you;
  const waiting = invites.length;
  const logo =
    branding && current && branding.tenantId === current.tenant_id
      ? branding.logoUrl
      : null;
  // The list floats over the page, anchored to the switcher (owner, #66,
  // 28 Oct 2026: inside the sidebar's scrolling panel it was clipped to the
  // panel's width and cut every name short). Placed before paint.
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const menu = menuRef.current;
      const anchor = containerRef.current;
      if (!menu || !anchor) return;
      const spot = menuPlace(anchor.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      menu.style.top = `${spot.top}px`;
      menu.style.left = `${spot.left}px`;
      menu.style.width = `${spot.width}px`;
      menu.style.maxHeight = `${spot.maxHeight}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, containerRef]);
  return (
    <div className={styles.container} ref={containerRef}>
      <button
        type="button"
        className={styles.trigger}
        data-loading={pending ? "" : undefined}
        // Opening the menu counts for the friction report (switch or not).
        data-sx-feature={open ? undefined : "workspace_menu"}
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Current workspace: ${title}${
          waiting
            ? ` · ${waiting} ${waiting === 1 ? "invitation" : "invitations"} waiting`
            : ""
        }`}
        title={title}
      >
        <span className={styles.tileWrap}>
          <WorkspaceTile
            workspace={shown}
            logoUrl={logo}
            size="sm"
            personName={personName}
            personPhotoUrl={personPhotoUrl}
            personEmail={personEmail}
          />
          {waiting ? <i className={styles.dot} /> : null}
        </span>
        <span className={styles.copy}>
          {inHomeBar ? (
            <>
              <small>Workspace</small>
              <b>
                {workspaceName(shown)} · {workspaceShortLine(shown)}
              </b>
            </>
          ) : (
            <>
              <b>{workspaceName(shown)}</b>
              <small>
                {tests.has(shown.tenant_id) ? <TestMark /> : null}
                {workspaceShortLine(shown)}
              </small>
            </>
          )}
        </span>
        <ChevronsUpDown
          size={14}
          className={styles.chevron}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div
          data-sx-feature="shell_workspace_switcher_switch_account_menu"
          ref={menuRef}
          className={styles.menu}
          role="menu"
          aria-label="Switch account"
        >
          <WorkspacePicker
            menu
            workspaces={workspaces}
            currentId={currentId ?? current?.tenant_id ?? null}
            picked={picked}
            onSelect={onSelect}
            onKeep={() => setOpen(false)}
            branding={branding}
            invites={invites}
            joining={joining}
            onJoin={onJoin}
            onCreate={onCreate}
            personName={personName}
            personPhotoUrl={personPhotoUrl}
            personEmail={personEmail}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Signed out there is no workspace to name: the switcher's place offers
 * sign-in instead, in the same size, so nothing moves when the session settles.
 */
export function GuestSwitcher({
  href,
  onSignIn,
}: {
  href: string;
  onSignIn: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <div className={styles.container}>
      <Link
        data-sx-feature="shell_workspace_switcher_sign_in"
        className={styles.trigger}
        href={href}
        onClick={onSignIn}
      >
        <span className={styles.tile} data-kind="personal" aria-hidden="true">
          <LogIn size={14} />
        </span>
        <span className={styles.copy}>
          <b>Sign in</b>
          <small>to see your calls</small>
        </span>
      </Link>
    </div>
  );
}
