"use client";

import {
  AudioLines,
  BellRing,
  Blocks,
  BookOpen,
  Bot,
  Building2,
  CalendarClock,
  ChevronRight,
  CircleAlert,
  ClipboardList,
  Clock3,
  Code,
  Copy,
  CreditCard,
  FileText,
  Filter,
  Flag,
  FlaskConical,
  History,
  Inbox,
  Kanban,
  LayoutList,
  Link2,
  ListChecks,
  Mail,
  MessageCircle,
  Mic,
  Music2,
  NotebookPen,
  Phone,
  PhoneCall,
  Plug,
  Route,
  Search,
  SendHorizontal,
  Sparkles,
  Star,
  Tag,
  Target,
  Trash2,
  TrendingUp,
  UploadCloud,
  UserPlus,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { ScreenLink } from "../screen-link";
import { litItem, type CalmItem, type CalmSection } from "./calm-areas";
import styles from "./calm-shell.module.css";

/** A row's icon, by its section and key. Sub rows have none. */
const ICONS: Record<string, LucideIcon> = {
  "shortcuts:add-lead": UserPlus,
  "shortcuts:upload": UploadCloud,
  "shortcuts:invite": UsersRound,
  "tasks:overdue": CircleAlert,
  "tasks:today": CalendarClock,
  "tasks:upcoming": ListChecks,
  "tasks:done": ClipboardList,
  "tasks:work": History,
  "leads:to-call": PhoneCall,
  "leads:all": LayoutList,
  "leads:board": Kanban,
  "leads:found": AudioLines,
  "leads:notes": NotebookPen,
  "leads:test": FlaskConical,
  "leads:older": Clock3,
  "leads:keep-fresh": Clock3,
  "leads:archived": Inbox,
  "leads:bin": Trash2,
  "calls:all": AudioLines,
  "calls:review": Flag,
  "calls:ready": FileText,
  "calls:mine": Phone,
  "calls:phones": Mic,
  "calls:older": History,
  "calls:upload": UploadCloud,
  "ask:chat": MessageCircle,
  "ask:lessons": BookOpen,
  "ask:missions": Target,
  "ask:saved": Star,
  "results:overview": LayoutList,
  "results:growth": TrendingUp,
  "results:coaching": Sparkles,
  "results:insights": Search,
  "results:numbers": ClipboardList,
  "results:messages": SendHorizontal,
  "people:team": Users,
  "people:targets": Target,
  "leads:facebook": Plug,
  "leads:forms": FileText,
  "leads:who": Route,
  "leads:stages": Filter,
  "leads:sources": Blocks,
  "leads:messages": Mail,
  "leads:tags": Tag,
  "leads:duplicates": Copy,
  "calls:sounds": Music2,
  "calls:call-ai": Bot,
  "company:workspace": Building2,
  "company:plan": CreditCard,
  "company:connections": Link2,
  "company:developers": Code,
  "company:alerts": BellRing,
};

export type CalmPanelProps = {
  sections: readonly CalmSection[];
  /** The address shown (a tapped place's, while it loads). */
  pathname: string | null;
  search: string;
  /** Hidden with "[" (the shell's own toggle and its saved state). */
  collapsed: boolean;
  /** The workspace switch, at the top until S1b moves it to the top bar. */
  head?: ReactNode;
  /** Rows the shell draws itself (Review, for gold reviewers). */
  extra?: ReactNode;
  /** The Setup guide row at the foot; null where it doesn't belong. */
  setupHref?: string | null;
  onAddLead?: () => void;
  older?: number;
  leadCounts?: Readonly<Record<string, number | undefined>>;
  leadViews?: ReactNode;
  leadFoot?: ReactNode;
};

function Row({
  section,
  item,
  here,
  onAddLead,
  count,
}: {
  section: string;
  item: CalmItem;
  here: boolean;
  onAddLead?: () => void;
  count?: number;
}) {
  const Icon = item.sub ? null : ICONS[`${section}:${item.key}`];
  const body = (
    <>
      {Icon ? <Icon size={16} strokeWidth={1.75} aria-hidden="true" /> : null}
      <span className={styles.rowLabel}>{item.label}</span>
      {count !== undefined ? (
        <span
          className={styles.rowCount}
          data-attention={(item.key === "never" && count > 0) || undefined}
        >
          {count.toLocaleString("en-IN")}
        </span>
      ) : null}
      {item.readOnly && count === undefined ? (
        <span className={styles.rowChip}>Read only</span>
      ) : null}
    </>
  );
  if (item.action === "add-lead" && onAddLead)
    return (
      <button
        type="button"
        className={styles.row}
        data-calm-row={`${section}:${item.key}`}
        onClick={onAddLead}
      >
        {body}
      </button>
    );
  return (
    <ScreenLink
      className={styles.row}
      href={item.href}
      // Mounted with its area: no burst of prefetches on the press.
      prefetch={false}
      data-calm-row={`${section}:${item.key}`}
      data-sub={item.sub ? "" : undefined}
      aria-current={here ? "page" : undefined}
    >
      {body}
    </ScreenLink>
  );
}

/**
 * The calm desktop's side panel (232 px): the lit area's pages, in headed
 * sections; Manage's four groups; the Setup guide row at the foot. "[" hides
 * it (the shell's handler); focus inside it moves to the rail first.
 * Mounted only where useDesktopUi() is true.
 */
export function CalmPanel({
  sections,
  pathname,
  search,
  collapsed,
  head = null,
  extra = null,
  setupHref = null,
  onAddLead,
  older,
  leadCounts,
  leadViews,
  leadFoot,
}: CalmPanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const lit = litItem(sections, pathname, search);
  // Hidden while focus is inside: focus goes to the lit area, never lost.
  useEffect(() => {
    const node = panel.current;
    if (!collapsed || !node?.contains(document.activeElement)) return;
    node.parentElement
      ?.querySelector<HTMLElement>(
        '[data-calm-rail] [aria-current="true"], [data-calm-rail] a',
      )
      ?.focus();
  }, [collapsed]);
  return (
    <div
      ref={panel}
      id="sales-xray-sidebar-panel"
      className={styles.panel}
      data-calm-panel=""
      data-collapsed={collapsed ? "" : undefined}
      inert={collapsed}
    >
      {head ? <div className={styles.panelHead}>{head}</div> : null}
      {sections.map((section) => (
        <div
          key={section.key}
          className={styles.section}
          role="group"
          aria-label={section.title}
          data-calm-section={section.key}
        >
          <p className={styles.sectionTitle} aria-hidden="true">
            {section.title}
          </p>
          {section.note ? <p className={styles.note}>{section.note}</p> : null}
          {section.items
            .filter(
              (item) =>
                section.key !== "leads" ||
                item.key !== "test" ||
                leadCounts?.test !== 0,
            )
            .map((item) => (
              <Row
                key={item.key}
                section={section.key}
                item={item}
                here={lit === `${section.key}:${item.key}`}
                onAddLead={onAddLead}
                count={
                  section.key === "leads"
                    ? ((item.key === "older"
                        ? leadCounts?.older || undefined
                        : leadCounts?.[item.key]) ??
                      (item.key === "older" ? older || undefined : undefined))
                    : undefined
                }
              />
            ))}
          {section.key === "results" ? extra : null}
        </div>
      ))}
      {leadViews}
      {leadFoot}
      {setupHref ? (
        <div className={styles.panelFoot}>
          <ScreenLink
            className={styles.setup}
            href={setupHref}
            prefetch={false}
            data-calm-row="setup"
          >
            <ListChecks size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className={styles.rowLabel}>Setup guide</span>
            <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
          </ScreenLink>
        </div>
      ) : null}
    </div>
  );
}
