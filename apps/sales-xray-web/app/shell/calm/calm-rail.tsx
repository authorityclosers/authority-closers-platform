"use client";

import {
  Bell,
  CircleHelp,
  ListChecks,
  LogIn,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  Settings,
  Sparkles,
  UploadCloud,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { useFreshBadge } from "./older/fresh-badge";
import {
  AskDipakGlyph,
  GrowthGlyph,
  HomeGlyph,
  LeadsGlyph,
} from "../nav-glyphs";
import { ScreenLink } from "../screen-link";
import type { CalmArea, CalmAreaKey } from "./calm-areas";
import styles from "./calm-shell.module.css";

export type CalmAccount = {
  /** Its name for screen readers ("Account"). */
  label: string;
  href: string;
  initials: string;
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
  open: boolean;
  current: boolean;
};

export type CalmRailProps = {
  areas: readonly CalmArea[];
  lit: CalmAreaKey | null;
  /** The Leads badge reads (signed in, loaded, in an organisation). */
  leadsLive: boolean;
  /** The panel is hidden: the lit area opens it again. */
  collapsed: boolean;
  onExpand: () => void;
  /** Hides or shows the panel, from the button under the logo ("["). */
  onToggle?: () => void;
  /** Signed in: What's new, Help, Alerts and You at the foot. */
  news?: { unseen: number; open: (anchor: HTMLElement) => void } | null;
  /** The shell's notifications bell (updates-bell.tsx), labelled Alerts. */
  bell?: ReactNode;
  account?: CalmAccount | null;
  /** The brand mark at the top (brand-lockup.tsx). */
  logo?: ReactNode;
  /** Resting the pointer on an area's icon opens its panel (rail-hover.ts). */
  hover?: (area: CalmAreaKey) => {
    onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
    onPointerLeave: (event: PointerEvent<HTMLElement>) => void;
  };
  /** The area whose panel the pointer opened. */
  peek?: CalmAreaKey | null;
};

const ICON = 20;
const STROKE = 1.75;

function AreaIcon({ area }: { area: CalmAreaKey }) {
  const props = { size: ICON, strokeWidth: STROKE, "aria-hidden": true };
  switch (area) {
    case "home":
      return <HomeGlyph {...props} />;
    case "tasks":
      return <ListChecks {...props} />;
    case "leads":
      return <LeadsGlyph {...props} />;
    case "chats":
      return <MessagesSquare {...props} />;
    case "calls":
      return <Phone {...props} />;
    case "ask":
      return <AskDipakGlyph {...props} />;
    case "results":
      return <GrowthGlyph {...props} />;
    case "manage":
      return <Settings {...props} />;
    case "signin":
      return <LogIn {...props} />;
  }
}

/** The one badge on the rail (A, Final round 2): what waits on Leads, in the
 *  problem tone once a lead has waited more than an hour. */
function LeadsBadge({ late, due }: { late: number; due: number }) {
  if (!due) return null;
  return (
    <span
      className={styles.railBadge}
      data-calm-badge=""
      data-tone={late ? "problem" : undefined}
      aria-hidden="true"
    >
      {due > 99 ? "99+" : due}
    </span>
  );
}

/**
 * The calm desktop's rail (80 px): each area an icon over its name, the lit
 * one on a pill with aria-current; one badge (Leads); You at the foot, whose
 * menu holds Alerts, What's new, Help and the account (owner, 15 Dec 2026:
 * "whats new help and alerts seems just there for no reason"). Mounted only
 * where useDesktopUi() is true.
 */
export function CalmRail({
  areas,
  lit,
  leadsLive,
  collapsed,
  onExpand,
  onToggle,
  news = null,
  bell = null,
  account = null,
  logo = null,
  hover,
  peek = null,
}: CalmRailProps) {
  const { late, due } = useFreshBadge(leadsLive);
  const leadsWords = [
    due ? `, ${due} to call` : "",
    late ? `, ${late} late` : "",
  ].join("");
  return (
    <nav className={styles.rail} aria-label="Areas" data-calm-rail="">
      {logo ? (
        <div
          className={styles.railLogo}
          data-toggles={onToggle ? "" : undefined}
        >
          {logo}
          {onToggle ? (
            // The logo is the panel's switch (owner, 15 Dec 2026, as in the
            // Claude and ChatGPT sidebars): pointed at or focused, the mark
            // gives way to the panel icon in the same place; a click hides
            // or shows the panel and nothing else moves.
            <button
              type="button"
              className={styles.logoToggle}
              data-sx-feature="shell_calm_rail_panel_toggle"
              onClick={onToggle}
              aria-label={collapsed ? "Show panel" : "Hide panel"}
              aria-keyshortcuts="["
              aria-controls="sales-xray-sidebar-panel"
              aria-expanded={!collapsed}
              title={collapsed ? "Show panel  [" : "Hide panel  ["}
              data-calm-show={collapsed ? "" : undefined}
              data-calm-hide={collapsed ? undefined : ""}
            >
              {collapsed ? (
                <PanelLeftOpen
                  size={20}
                  strokeWidth={STROKE}
                  aria-hidden="true"
                />
              ) : (
                <PanelLeftClose
                  size={20}
                  strokeWidth={STROKE}
                  aria-hidden="true"
                />
              )}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className={styles.railAreas}>
        {areas.map((area) => {
          const here = area.key === lit;
          const upload = area.key === "calls" && area.label !== "Calls";
          return (
            <ScreenLink
              data-sx-feature="shell_calm_rail"
              key={area.key}
              className={styles.railItem}
              href={area.href}
              data-calm-area={area.key}
              data-peek={peek === area.key && !here ? "" : undefined}
              {...hover?.(area.key)}
              aria-current={here ? "true" : undefined}
              aria-label={
                area.key === "leads" ? `${area.label}${leadsWords}` : undefined
              }
              title={area.readOnly ? `${area.label} · read only` : undefined}
              onClick={(event) => {
                // Hidden panel: the lit area brings it back, in place.
                if (here && collapsed) {
                  event.preventDefault();
                  onExpand();
                }
              }}
            >
              <span className={styles.railIcon}>
                {upload ? (
                  <UploadCloud
                    size={ICON}
                    strokeWidth={STROKE}
                    aria-hidden="true"
                  />
                ) : (
                  <AreaIcon area={area.key} />
                )}
                {area.key === "leads" ? (
                  <LeadsBadge late={late} due={due} />
                ) : null}
              </span>
              <span className={styles.railLabel}>{area.label}</span>
            </ScreenLink>
          );
        })}
      </div>
      {news || bell || account ? (
        <RailYou news={news} bell={bell} account={account} />
      ) : null}
    </nav>
  );
}

/**
 * The rail's foot: You, and a small menu beside it with Alerts, What's new,
 * Help and the account. The shell's bell stays mounted here, out of sight,
 * so its own panel opens exactly as before; a dot on You says something is
 * unread (a new alert, by CSS, or news).
 */
function RailYou({
  news,
  bell,
  account,
}: Pick<CalmRailProps, "news" | "bell" | "account">) {
  const [open, setOpen] = useState(false);
  const foot = useRef<HTMLDivElement>(null);
  const bellSlot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (!foot.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const unseen = news?.unseen ?? 0;
  return (
    <div className={styles.railFoot} ref={foot} data-calm-foot-menu="">
      {bell ? (
        // Out of sight, still mounted: its panel opens from the menu row.
        <div
          className={styles.railBellSlot}
          ref={bellSlot}
          data-calm-foot="alerts"
        >
          {bell}
        </div>
      ) : null}
      <button
        type="button"
        className={styles.railFootItem}
        aria-label={unseen ? `You, ${unseen} new` : "You"}
        title="You"
        aria-haspopup="menu"
        aria-expanded={open}
        data-calm-foot="you"
        data-sx-feature="shell_calm_rail_you_open"
        data-news={unseen ? "" : undefined}
        onClick={() => setOpen((was) => !was)}
      >
        <span className={styles.railAvatar} aria-hidden="true">
          {account?.initials || <UserRound size={14} strokeWidth={STROKE} />}
        </span>
        <span className={styles.railLabel} aria-hidden="true">
          Account
        </span>
      </button>
      {open ? (
        <div
          className={styles.youMenu}
          role="menu"
          aria-label="You"
          data-sx-feature="shell_calm_rail_you_menu"
        >
          {bell ? (
            <button
              type="button"
              role="menuitem"
              className={styles.youRow}
              data-sx-feature="shell_calm_rail_alerts"
              onClick={() => {
                setOpen(false);
                bellSlot.current?.querySelector("button")?.click();
              }}
            >
              <Bell size={16} strokeWidth={STROKE} aria-hidden="true" />
              Alerts
            </button>
          ) : null}
          {news ? (
            <button
              type="button"
              role="menuitem"
              className={styles.youRow}
              data-sx-feature="shell_calm_rail_foot"
              onClick={(event) => {
                setOpen(false);
                news.open(event.currentTarget);
              }}
            >
              <Sparkles size={16} strokeWidth={STROKE} aria-hidden="true" />
              What&apos;s new
              {unseen ? (
                <span className={styles.youCount}>{unseen}</span>
              ) : null}
            </button>
          ) : null}
          <Link
            role="menuitem"
            className={styles.youRow}
            href="/settings/help"
            data-sx-feature="shell_calm_rail_help"
            prefetch={false}
            data-calm-foot="help"
            onClick={() => setOpen(false)}
          >
            <CircleHelp size={16} strokeWidth={STROKE} aria-hidden="true" />
            Help
          </Link>
          {account ? (
            <Link
              role="menuitem"
              className={styles.youRow}
              href={account.href}
              data-sx-feature="shell_calm_rail_click"
              aria-label={account.label}
              aria-current={account.current ? "page" : undefined}
              onClick={(event) => {
                setOpen(false);
                account.onClick(event);
              }}
            >
              <Settings size={16} strokeWidth={STROKE} aria-hidden="true" />
              Account
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
