// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import { Check, ChevronsUpDown, MailOpen, Plus } from "lucide-react";
import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { roleLabel } from "../organisation/roles";
import { WorkspaceTile } from "../shell/workspace-picker";
import { menuPlace, type WorkspaceSwitcher } from "../shell/workspace-switcher";
import styles from "./workspace-switcher.module.css";

type Props = ComponentProps<typeof WorkspaceSwitcher> & { rail: boolean };
const desktopRole = (role: string | null) =>
  role === "member" ? "Salesperson" : roleLabel(role);

export function DesktopWorkspaceSwitcher({
  workspaces,
  currentId,
  picked,
  personName,
  personEmail,
  personPhotoUrl,
  branding,
  pending,
  open,
  setOpen,
  containerRef,
  onSelect,
  invites = [],
  joining,
  onJoin,
  onCreate,
  rail,
}: Props) {
  const current =
    workspaces.find((item) => item.tenant_id === (picked ?? currentId)) ?? null;
  const title =
    current?.kind === "personal"
      ? "Your own calls"
      : (current?.name ?? "Your workspace");
  const personal = workspaces.filter(
    (item) => item.kind === "personal" && item.sales_xray_enabled !== false,
  );
  const companies = workspaces.filter(
    (item) => item.kind === "organisation" && item.sales_xray_enabled !== false,
  );
  const menu = useRef<HTMLDivElement>(null);
  const tile = (workspace: NonNullable<typeof current>, size: "sm" | "lg") => (
    <WorkspaceTile
      workspace={workspace}
      size={size}
      logoUrl={
        branding?.tenantId === workspace.tenant_id
          ? branding.logoUrl
          : workspace.logo_url
      }
      personName={personName}
      personPhotoUrl={personPhotoUrl}
      personEmail={personEmail}
    />
  );

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!containerRef.current || !menu.current) return;
      const spot = menuPlace(containerRef.current.getBoundingClientRect(), {
        width: innerWidth,
        height: innerHeight,
      });
      Object.assign(menu.current.style, {
        top: `${spot.top}px`,
        left: `${spot.left}px`,
        width: `${spot.width}px`,
        maxHeight: `${spot.maxHeight}px`,
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [containerRef, open, rail]);

  const list = (list: typeof companies) =>
    list.map((workspace) => {
      const selected = workspace.tenant_id === (picked ?? currentId);
      return (
        <button
          key={workspace.tenant_id}
          type="button"
          role="menuitemradio"
          aria-checked={selected}
          className={styles.option}
          disabled={picked != null}
          onClick={() => {
            if (selected) setOpen(false);
            else onSelect(workspace.tenant_id);
          }}
        >
          {tile(workspace, "lg")}
          <span>
            <b>
              {workspace.kind === "personal"
                ? "Your own calls"
                : workspace.name}
            </b>
            {workspace.kind === "organisation" ? (
              <small>{desktopRole(workspace.role)}</small>
            ) : null}
          </span>
          {selected ? <Check size={16} aria-hidden="true" /> : null}
        </button>
      );
    });

  return (
    <div
      className={styles.container}
      ref={containerRef}
      data-rail={rail ? "" : undefined}
    >
      <button
        type="button"
        className={styles.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "sx-vshell-workspaces" : undefined}
        aria-label={`Switch workspace, ${title}`}
        data-sx-feature={open ? undefined : "workspace_menu"}
        onClick={() => setOpen(!open)}
        disabled={pending}
      >
        {rail && current ? tile(current, "sm") : null}
        {rail && !current ? (
          <ChevronsUpDown size={18} aria-hidden="true" />
        ) : null}
        {!rail ? (
          <>
            <span>
              <b>{pending ? "Your workspace" : title}</b>
              {current?.kind === "organisation" ? (
                <small>{desktopRole(current.role)}</small>
              ) : null}
            </span>
            <ChevronsUpDown size={14} aria-hidden="true" />
          </>
        ) : null}
      </button>
      {open ? (
        <div
          className={styles.menu}
          id="sx-vshell-workspaces"
          role="menu"
          aria-label="Switch workspace"
          ref={menu}
        >
          {list(companies)}
          {companies.length && personal.length ? <hr /> : null}
          {list(personal)}
          {invites.length > 0 && onJoin ? (
            <>
              <p>Invitations</p>
              {invites.map((invite) => (
                <button
                  type="button"
                  role="menuitem"
                  key={invite.inviteId}
                  className={styles.option}
                  disabled={!!joining}
                  onClick={() => onJoin(invite)}
                >
                  <MailOpen size={17} aria-hidden="true" />
                  <span>
                    <b>{invite.organisationName}</b>
                    <small>{desktopRole(invite.role)}</small>
                  </span>
                  <small>
                    {joining === invite.inviteId ? "Joining…" : "Join"}
                  </small>
                </button>
              ))}
            </>
          ) : null}
          {onCreate ? (
            <button
              type="button"
              role="menuitem"
              className={styles.option}
              onClick={onCreate}
            >
              <Plus size={17} aria-hidden="true" />
              Create an organisation
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
