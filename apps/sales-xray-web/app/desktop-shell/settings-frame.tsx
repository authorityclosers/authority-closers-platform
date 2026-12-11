// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import Link from "next/link";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PageHeader } from "../ds/page-kit";
import { manageNav } from "./manage-nav";
import type { CalmViewer } from "./route-map";
import { roleLabel } from "../organisation/roles";
import { accountInitials } from "../shell/account-initials";
import { useShellProfile } from "../shell/profile-store";
import { AccountAvatarImage } from "../speaker-avatar";
import { useWorkspaceAccess } from "../workspace-access";
import { useCanHere } from "../workspace-role";
import {
  findSettings,
  settingsAreas,
  settingsHome,
  settingsLocation,
  type DesktopSettingsArea,
  type SettingsSpace,
} from "./settings-catalog";
import { DesktopSettingsHome } from "./settings-home";
import styles from "./settings-frame.module.css";

export type SettingsPerson = {
  name: string;
  initials: string;
  line: string;
  photo: string | null;
};

export function SettingsAvatar({ person }: { person: SettingsPerson }) {
  return (
    <span className={styles.avatar} aria-hidden="true">
      <AccountAvatarImage photoUrl={person.photo}>
        {person.initials}
      </AccountAvatarImage>
    </span>
  );
}

function SettingsSearch({ areas }: { areas: DesktopSettingsArea[] }) {
  const [query, setQuery] = useState("");
  const id = useId();
  const matches = findSettings(areas, query);
  return (
    <div role="search" className={styles.search} aria-label="Search settings">
      <label className={styles.searchBox}>
        <Search size={17} aria-hidden="true" />
        <input
          type="search"
          value={query}
          placeholder="Search settings"
          aria-label="Search settings"
          aria-controls={query.trim() ? id : undefined}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setQuery("");
          }}
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            aria-label="Clear search"
          >
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </label>
      {query.trim() && (
        <ul
          id={id}
          className={styles.matches}
          aria-live="polite"
          aria-label="Matching settings"
        >
          {matches.length ? (
            matches.map(({ row, area }) => (
              <li key={row.href}>
                <Link
                  href={row.href}
                  scroll={false}
                  onClick={() => setQuery("")}
                >
                  <span>
                    <strong>{row.label}</strong>
                    <small>
                      {area} · {row.lede}
                    </small>
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                </Link>
              </li>
            ))
          ) : (
            <li className={styles.noMatches}>
              No settings match “{query.trim()}”.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

type BrowserNavigation = EventTarget & {
  canGoBack: boolean;
  canGoForward: boolean;
};

function SettingsHistory() {
  const router = useRouter();
  const [steps, setSteps] = useState({ back: false, forward: false });
  useEffect(() => {
    const navigation = (window as Window & { navigation?: BrowserNavigation })
      .navigation;
    const read = () =>
      setSteps({
        back: navigation?.canGoBack ?? window.history.length > 1,
        forward: navigation?.canGoForward ?? true,
      });
    read();
    navigation?.addEventListener("currententrychange", read);
    window.addEventListener("popstate", read);
    return () => {
      navigation?.removeEventListener("currententrychange", read);
      window.removeEventListener("popstate", read);
    };
  }, []);
  return (
    <span className={styles.steps}>
      <button
        type="button"
        aria-label="Back"
        disabled={!steps.back}
        onClick={() => router.back()}
      >
        <ChevronLeft size={17} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Forward"
        disabled={!steps.forward}
        onClick={() => router.forward()}
      >
        <ChevronRight size={17} aria-hidden="true" />
      </button>
    </span>
  );
}

function SettingsCrumbs({
  space,
  group,
  title,
}: {
  space: SettingsSpace;
  group?: string;
  title: string;
}) {
  return (
    <nav className={styles.crumbs} aria-label="Where you are in settings">
      <SettingsHistory />
      <ol>
        <li>
          <Link href={settingsHome(space)} scroll={false}>
            {space === "company" ? "Manage" : "Your settings"}
          </Link>
        </li>
        {group && group !== title && (
          <li>
            <ChevronRight size={13} aria-hidden="true" />
            {group}
          </li>
        )}
        <li>
          <ChevronRight size={13} aria-hidden="true" />
          <span aria-current="page">{title}</span>
        </li>
      </ol>
    </nav>
  );
}

export const desktopSettingsWorkspace = (
  access: ReturnType<typeof useWorkspaceAccess>,
) =>
  access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );

export function DesktopSettingsFrame({
  children,
  sectionHref,
}: {
  children?: ReactNode;
  sectionHref?: string;
}) {
  const pathname = usePathname() ?? "/settings";
  const access = useWorkspaceAccess();
  const workspace = desktopSettingsWorkspace(access);
  const viewer: CalmViewer = {
    kind: workspace?.kind ?? "unknown",
    role: workspace?.role ?? null,
  };
  const canHere = useCanHere();
  const companyAvailable = manageNav(viewer).length > 0;
  const location = settingsLocation(sectionHref ?? pathname, companyAvailable);
  const { space } = location;
  const home = pathname === settingsHome(space) && !sectionHref;
  const areas = settingsAreas(space, viewer, canHere);
  const row =
    areas
      .flatMap((area) => area.rows)
      .find((item) => item.href === location.current?.href) ?? location.current;
  const area =
    areas.find(({ rows }) => rows.some((item) => item.href === row?.href))
      ?.label ?? location.area;
  const title = row?.label ?? location.title;
  const lede = row?.lede ?? location.lede;
  const profile = useShellProfile(access?.authenticated === true, true, true);
  const name = profile?.name?.trim() || profile?.email || "Your account";
  const person = {
    name,
    initials: accountInitials(profile?.name ?? null, profile?.email ?? null),
    photo: profile?.photo_url ?? null,
    line: workspace?.role
      ? [roleLabel(workspace.role), workspace.name].filter(Boolean).join(" · ")
      : (profile?.email ?? ""),
  };
  const list = useRef<HTMLElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    detail.current?.scrollTo?.({ top: 0 });
    const box = list.current;
    const item = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !item) return;
    const outer = box.getBoundingClientRect();
    const inner = item.getBoundingClientRect();
    if (inner.top < outer.top + 8)
      box.scrollTop -= outer.top + 8 - inner.top + 40;
    else if (inner.bottom > outer.bottom - 8)
      box.scrollTop += inner.bottom - (outer.bottom - 8) + 40;
  }, [row?.href, pathname, title]);
  return (
    <div className={styles.frame} data-desktop-settings={space}>
      <nav className={styles.list} aria-label="Settings sections" ref={list}>
        <div className={styles.listHead}>
          <Link
            className={styles.title}
            href={settingsHome(space)}
            scroll={false}
            aria-current={home ? "page" : undefined}
          >
            {space === "company" ? "Manage" : "Settings"}
          </Link>
          {home && <SettingsHistory />}
        </div>
        <SettingsSearch key={space} areas={areas} />
        {space === "personal" && companyAvailable && (
          <Link href="/manage" className={styles.jump} scroll={false}>
            Company settings
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        )}
        <Link
          href="/settings/profile"
          className={styles.me}
          scroll={false}
          aria-current={row?.href === "/settings/profile" ? "page" : undefined}
        >
          <SettingsAvatar person={person} />
          <span>
            <strong>{person.name}</strong>
            <small>{person.line}</small>
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
        {areas.map(({ label, tone, rows }) => (
          <section className={styles.group} key={label} aria-label={label}>
            <h2>{label}</h2>
            <ul>
              {rows
                .filter(({ href }) => href !== "/settings/profile")
                .map(({ href, label, Icon }) => (
                  <li key={href}>
                    <Link
                      href={href}
                      scroll={false}
                      aria-current={row?.href === href ? "page" : undefined}
                      className={styles.row}
                    >
                      <span className={styles.tile} data-tone={tone}>
                        <Icon size={16} aria-hidden="true" />
                      </span>
                      <span>{label}</span>
                      <ChevronRight
                        size={15}
                        className={styles.rowChevron}
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </nav>
      <div className={styles.detail} id="settings-content" ref={detail}>
        {home ? (
          <DesktopSettingsHome
            key={`${space}:${workspace?.tenant_id ?? ""}`}
            space={space}
            person={person}
            avatar={<SettingsAvatar person={person} />}
            workspace={workspace}
            areas={areas}
          />
        ) : (
          <>
            {title && (
              <>
                <SettingsCrumbs space={space} group={area} title={title} />
                {row?.href !== "/settings/team" ? (
                  <PageHeader title={title} lede={lede} />
                ) : null}
              </>
            )}
            {children}
          </>
        )}
      </div>
    </div>
  );
}
