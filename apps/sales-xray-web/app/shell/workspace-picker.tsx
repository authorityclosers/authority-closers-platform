"use client";

/**
 * Choosing where you work (design system v2; owner, 20 Oct: "workspaces
 * shifter needs to be made in a far better way").
 *
 * One list, used by the sidebar's switcher and the phone account sheet:
 * - the current workspace first and prominent, with what it is and your
 *   role in it;
 * - every other workspace one tap away;
 * - invitations waiting, each joined in one tap;
 * - "Create an organisation" apart from the list, as an action, never
 *   mistaken for a place you can switch to.
 */
import { roleLabel } from "../organisation/roles";
import {
  Building2,
  Check,
  ChevronRight,
  MailOpen,
  UserRound,
} from "lucide-react";

import { useTestCompanies } from "../companies/my-companies";
import type { PendingInvite } from "../organisation/organisation-api";
import type { SalesXrayWorkspace } from "../sales-xray-workspaces";
import type { Branding } from "./branding-store";
import { OrgLogo } from "./org-logo";
import { AccountAvatarImage } from "../speaker-avatar";
import { TestMark } from "../welcome/start/test-mark";
import { accountInitials } from "./account-initials";
import styles from "./workspace-picker.module.css";

export type PickerWorkspace = Pick<
  SalesXrayWorkspace,
  "tenant_id" | "kind" | "name"
> &
  Partial<Pick<SalesXrayWorkspace, "role" | "logo_url">>;

export function workspaceInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0]?.slice(0, 2) || "·").toUpperCase();
}

/** Stable across list order, reloads and themes; colours come from the kit. */
export function workspaceTint(name: string): number {
  let hash = 0;
  for (const letter of name.trim().toLowerCase())
    hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return hash % 5;
}

const ROLE: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  manager: "Sales manager",
  member: "Seller",
  viewer: "Viewer",
  finance: "Finance",
};

/** How an invitation names its role: "Join Acme as a sales manager". */
const INVITED_AS: Record<string, string> = {
  admin: "an admin",
  manager: "a sales manager",
  member: "a seller",
  viewer: "a viewer",
  finance: "finance",
};

/** "Personal · Just you", "Organisation · Admin". */
export function workspaceLine(workspace: PickerWorkspace): string {
  if (workspace.kind === "personal") return "Personal · Just you";
  const role = workspace.role ? ROLE[workspace.role] : null;
  return role ? `Organisation · ${role}` : "Organisation";
}

/**
 * The short line under the current workspace's name in the narrow switcher:
 * the role alone ("Owner"), since the name above says which organisation;
 * "Organisation · Owner" was cut mid-word in the rail (polish pass, 24 Oct
 * 2026). The picker's list keeps workspaceLine.
 */
export function workspaceShortLine(workspace: PickerWorkspace): string {
  if (workspace.kind === "personal") return "Just you";
  return (workspace.role ? ROLE[workspace.role] : null) ?? "Organisation";
}

/** Personal shows as "Personal", an organisation by its name. */
export function workspaceName(workspace: PickerWorkspace): string {
  return workspace.kind === "personal" ? "Personal" : workspace.name;
}

export function WorkspaceTile({
  workspace,
  logoUrl = null,
  size = "md",
  personName = null,
  personPhotoUrl = null,
  personEmail = null,
  plain = false,
}: {
  workspace: PickerWorkspace;
  /** Personal as your initials, not the profile face (owner, live bench,
   *  11 Dec 2026: the bear in the workspace list looked childish). */
  plain?: boolean;
  logoUrl?: string | null;
  /** xs: beside a name in a top bar; xl: a page's own header. */
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  /** Personal shows your own initials, never the word "Personal". */
  personName?: string | null;
  personPhotoUrl?: string | null;
  personEmail?: string | null;
}) {
  return (
    <span
      className={styles.tile}
      data-kind={workspace.kind}
      data-size={size}
      data-tint={workspaceTint(workspace.name)}
      aria-hidden="true"
    >
      {workspace.kind === "personal" && plain ? (
        // Initials only: no photo, no character (owner, 11 Dec 2026).
        <span>
          {accountInitials(personName, personEmail) || <UserRound size={18} />}
        </span>
      ) : workspace.kind === "personal" ? (
        <AccountAvatarImage photoUrl={personPhotoUrl}>
          {accountInitials(personName, personEmail) || <UserRound size={18} />}
        </AccountAvatarImage>
      ) : (
        <OrgLogo
          src={logoUrl ?? workspace.logo_url}
          fallback={workspaceInitials(workspace.name)}
        />
      )}
    </span>
  );
}

export function WorkspacePicker({
  workspaces,
  currentId,
  onSelect,
  branding = null,
  invites = [],
  joining = null,
  onJoin,
  onCreate,
  onKeep,
  menu = false,
  sheet = false,
  picked = null,
  personName = null,
  personPhotoUrl = null,
  personEmail = null,
}: {
  workspaces: readonly PickerWorkspace[];
  currentId: string | null;
  /**
   * A workspace just tapped (owner bug #17): its row takes the tick where it
   * is, the list keeping its order, while the switch is on its way.
   */
  picked?: string | null;
  onSelect: (tenantId: string) => void;
  /** A tap on the current workspace: nothing to switch, so just close. */
  onKeep?: () => void;
  /** The selected workspace's logo, when it has one. */
  branding?: Branding | null;
  invites?: readonly PendingInvite[];
  joining?: string | null;
  onJoin?: (invite: PendingInvite) => void;
  /** Offered only where the server can create organisations. */
  onCreate?: () => void;
  /** Inside a menu button's popup: menu roles for the items. */
  menu?: boolean;
  /** The phone's workspace sheet (25 Dec 2026): each place says only your role
   *  in it, the current one has a tick, nothing explains itself. */
  sheet?: boolean;
  /** For Personal's tile: your initials. */
  personName?: string | null;
  personPhotoUrl?: string | null;
  personEmail?: string | null;
}) {
  const tests = useTestCompanies();
  // One tap switches (owner, live bench, 11 Dec 2026), replacing the
  // "Switch to <name>?" step ph2-15 added on 1 Nov 2026.
  const current =
    workspaces.find((workspace) => workspace.tenant_id === currentId) ?? null;
  const others = workspaces.filter(
    (workspace) => workspace.tenant_id !== current?.tenant_id,
  );
  const logoFor = (workspace: PickerWorkspace) =>
    branding && branding.tenantId === workspace.tenant_id
      ? branding.logoUrl
      : workspace.logo_url;
  const line = sheet ? workspaceShortLine : workspaceLine;
  const itemRole = menu ? "menuitemradio" : undefined;
  return (
    <div className={styles.picker} data-sheet={sheet ? "" : undefined}>
      {current ? (
        <button
          data-sx-feature="shell_workspace_picker_current"
          data-sx-value="custom"
          type="button"
          className={styles.current}
          role={itemRole}
          aria-checked={menu ? true : undefined}
          aria-current={menu ? undefined : "true"}
          onClick={onKeep}
        >
          <WorkspaceTile
            workspace={current}
            logoUrl={logoFor(current)}
            size="lg"
            plain
            personName={personName}
            personPhotoUrl={personPhotoUrl}
            personEmail={personEmail}
          />
          <span className={styles.copy}>
            <b title={workspaceName(current)}>{workspaceName(current)}</b>
            <small>
              {tests.has(current.tenant_id) ? <TestMark /> : null}
              {line(current)}
            </small>
          </span>
          {picked && picked !== current.tenant_id ? null : sheet ? (
            <Check size={20} className={styles.check} aria-label="Current" />
          ) : (
            <span className={styles.currentTag}>
              <Check size={14} strokeWidth={2.6} aria-label="Current" />
              <span aria-hidden="true">Current</span>
            </span>
          )}
        </button>
      ) : null}
      {others.length ? (
        <>
          {sheet ? null : <p className={styles.label}>Switch to</p>}
          <div className={styles.group}>
            {others.map((workspace) => {
              return (
                <button
                  data-sx-feature="shell_workspace_picker_activate"
                  data-sx-value="custom"
                  key={workspace.tenant_id}
                  type="button"
                  role={itemRole}
                  aria-checked={
                    menu ? workspace.tenant_id === picked : undefined
                  }
                  className={styles.item}
                  data-picked={workspace.tenant_id === picked ? "" : undefined}
                  // One tap switches (owner, live bench, 11 Dec 2026: no
                  // confirmation, change directly).
                  onClick={() => onSelect(workspace.tenant_id)}
                >
                  <WorkspaceTile
                    workspace={workspace}
                    logoUrl={logoFor(workspace)}
                    plain
                    personName={personName}
                    personPhotoUrl={personPhotoUrl}
                    personEmail={personEmail}
                  />
                  <span className={styles.copy}>
                    <b title={workspaceName(workspace)}>
                      {workspaceName(workspace)}
                    </b>
                    <small>
                      {tests.has(workspace.tenant_id) ? <TestMark /> : null}
                      {line(workspace)}
                    </small>
                  </span>
                  {workspace.tenant_id === picked ? (
                    <Check
                      size={16}
                      className={styles.check}
                      aria-hidden="true"
                    />
                  ) : (
                    <ChevronRight
                      size={18}
                      className={styles.go}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
      {invites.length && onJoin ? (
        <>
          <p className={styles.label}>Invitations</p>
          {invites.map((invite) => (
            <button
              data-sx-feature="shell_workspace_picker_join"
              data-sx-value="custom"
              key={invite.inviteId}
              type="button"
              role={menu ? "menuitem" : undefined}
              className={styles.item}
              disabled={joining !== null}
              aria-label={`Join ${invite.organisationName} as ${
                INVITED_AS[invite.role] ?? "a member"
              }`}
              onClick={() => onJoin(invite)}
            >
              <span
                className={styles.tile}
                data-kind="invite"
                aria-hidden="true"
              >
                <MailOpen size={15} />
              </span>
              <span className={styles.copy}>
                <b title={invite.organisationName}>{invite.organisationName}</b>
                <small>Invited as {roleLabel(invite.role).toLowerCase()}</small>
              </span>
              <span className={styles.join} aria-hidden="true">
                {joining === invite.inviteId ? "Joining…" : "Join"}
              </span>
            </button>
          ))}
        </>
      ) : null}
      {/* Create appears only where the server can do it (AUT-1694), and as
          an action of its own, apart from the places you can switch to. */}
      {onCreate ? (
        <button
          data-sx-feature="shell_workspace_picker_create_an_organisation"
          type="button"
          role={menu ? "menuitem" : undefined}
          className={styles.create}
          onClick={onCreate}
        >
          <span className={styles.createIcon} aria-hidden="true">
            <Building2 size={20} strokeWidth={2.1} />
          </span>
          <span className={styles.copy}>
            <b>Create an organisation</b>
            {sheet ? null : (
              <small>For a team: sellers, calls and reports together</small>
            )}
          </span>
          <ChevronRight size={18} className={styles.go} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
