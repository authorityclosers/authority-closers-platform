"use client";

import {
  CircleHelp,
  ListChecks,
  LogIn,
  MessagesSquare,
  Phone,
  Settings,
  Sparkles,
  UploadCloud,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import type { MouseEvent, PointerEvent, ReactNode } from "react";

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
 * one on a pill with aria-current; one badge (Leads); What's new, Help,
 * Alerts and You at the foot. Mounted only where useDesktopUi() is true.
 */
export function CalmRail({
  areas,
  lit,
  leadsLive,
  collapsed,
  onExpand,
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
      {logo ? <div className={styles.railLogo}>{logo}</div> : null}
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
        <div className={styles.railFoot}>
          {news ? (
            <button
              data-sx-feature="shell_calm_rail_foot"
              type="button"
              className={styles.railFootItem}
              onClick={(event) => news.open(event.currentTarget)}
              title="What's new"
              aria-label={
                news.unseen ? `What's new, ${news.unseen} new` : "What's new"
              }
              aria-haspopup="dialog"
            >
              <span className={styles.railFootIcon}>
                <Sparkles size={18} strokeWidth={STROKE} aria-hidden="true" />
                {news.unseen ? (
                  <i className={styles.railDot} data-tone="new" />
                ) : null}
              </span>
              <span className={styles.railLabel} aria-hidden="true">
                What&apos;s new
              </span>
            </button>
          ) : null}
          {news ? (
            <Link
              data-sx-feature="shell_calm_rail_help"
              className={styles.railFootItem}
              href="/settings/help"
              prefetch={false}
              title="Help"
              data-calm-foot="help"
            >
              <span className={styles.railFootIcon}>
                <CircleHelp size={18} strokeWidth={STROKE} aria-hidden="true" />
              </span>
              <span className={styles.railLabel}>Help</span>
            </Link>
          ) : null}
          {bell ? (
            // The bell's own button covers the whole cell (calm-shell CSS).
            <div className={styles.railBell} data-calm-foot="alerts">
              {bell}
              <span className={styles.railLabel} aria-hidden="true">
                Alerts
              </span>
            </div>
          ) : null}
          {account ? (
            <Link
              data-sx-feature="shell_calm_rail_click"
              className={styles.railFootItem}
              href={account.href}
              onClick={account.onClick}
              aria-label={account.label}
              title={account.label}
              aria-haspopup="dialog"
              aria-expanded={account.open}
              aria-current={account.current ? "page" : undefined}
              data-calm-foot="you"
            >
              <span className={styles.railAvatar} aria-hidden="true">
                {account.initials || (
                  <UserRound size={14} strokeWidth={STROKE} />
                )}
              </span>
              <span className={styles.railLabel} aria-hidden="true">
                You
              </span>
            </Link>
          ) : null}
        </div>
      ) : null}
    </nav>
  );
}
