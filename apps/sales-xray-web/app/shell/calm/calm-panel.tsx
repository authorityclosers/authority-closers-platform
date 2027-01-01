"use client";

import {
  AudioLines,
  Banknote,
  BellRing,
  Blocks,
  BookOpen,
  Bot,
  BrainCircuit,
  Building2,
  CalendarClock,
  ChevronRight,
  ClipboardList,
  Clock3,
  Code,
  Copy,
  CreditCard,
  Dumbbell,
  FileText,
  Filter,
  Flag,
  FlaskConical,
  GraduationCap,
  History,
  Inbox,
  Kanban,
  LayoutList,
  Link2,
  ListChecks,
  Mail,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Mic,
  Music2,
  NotebookPen,
  Package,
  Phone,
  PhoneCall,
  Plug,
  Route,
  Search,
  SendHorizontal,
  Sparkles,
  Star,
  Store,
  MapPinned,
  Tag,
  Target,
  ThumbsUp,
  Trash2,
  TrendingUp,
  UploadCloud,
  UserPlus,
  UserRound,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useRef,
  type PointerEvent,
  type ReactNode,
} from "react";

import { LeakyPipe } from "../../leakage/leaky-pipe";
import { ScreenLink } from "../screen-link";
import { litItem, type CalmItem, type CalmSection } from "./calm-areas";
import { recentAge, type Recent, type RecentKind } from "./recents";
import styles from "./calm-shell.module.css";

/** A row's icon, by its section and key. Sub rows have none. */
const ICONS: Record<string, LucideIcon> = {
  "home:brain": BrainCircuit,
  "home:team-day": Users,
  "home:follow-ups": CalendarClock,
  "home:never": PhoneCall,
  "home:board": Kanban,
  "home:review": Flag,
  "home:ready": FileText,
  "home:growth": TrendingUp,
  "shortcuts:add-lead": UserPlus,
  "shortcuts:upload": UploadCloud,
  "shortcuts:invite": UsersRound,
  "tasks:all": ListChecks,
  "tasks:work": History,
  "leads:to-call": PhoneCall,
  "leads:interested": ThumbsUp,
  "leads:all": LayoutList,
  "leads:money": Banknote,
  "leads:products": Package,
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
  "calls:upload": UploadCloud,
  "ask:chat": MessageCircle,
  "ask:brain": BrainCircuit,
  "ask:lessons": BookOpen,
  "ask:missions": Target,
  "ask:practice": Dumbbell,
  "ask:training": GraduationCap,
  "ask:saved": Star,
  "results:overview": LayoutList,
  "results:growth": TrendingUp,
  "results:coaching": Sparkles,
  "results:insights": Search,
  "results:leakage": LeakyPipe,
  "results:campaigns": Megaphone,
  "results:market": Store,
  "results:map": MapPinned,
  "results:numbers": ClipboardList,
  "results:messages": SendHorizontal,
  "company:team": Users,
  "company:targets": Target,
  "leads:facebook": Plug,
  "leads:forms": FileText,
  "leads:who": Route,
  "leads:stages": Filter,
  "leads:sources": Blocks,
  "leads:messages": Mail,
  "leads:tags": Tag,
  "leads:duplicates": Copy,
  "once:sounds": Music2,
  "calls:call-ai": Bot,
  "company:workspace": Building2,
  "company:plan": CreditCard,
  "leads:connections": Link2,
  "once:developers": Code,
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
  /** Pairs of leads that wait in Manage's Duplicates. */
  duplicates?: number;
  /** Home's panel: the leads, calls and pages opened last (recents.ts). */
  recents?: readonly Recent[] | null;
  /** In place of the pages: the list the open call came from; it is given the
   *  pages for as long as it has nothing to show. */
  list?: ((pages: ReactNode) => ReactNode) | null;
  /** The panel shows an area the pointer opened from the rail. */
  peek?: string | null;
  onPointerEnter?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLDivElement>) => void;
};

const RECENT_ICONS: Record<RecentKind, LucideIcon> = {
  lead: UserRound,
  call: Phone,
  chat: MessagesSquare,
  page: FileText,
};

/** Home's panel (owner, desktop bench, 12 Dec 2026: Recent in place of
 *  Shortcuts): what you opened last, one click back to it. Nothing opened
 *  yet, nothing said: Home's own pages stand above it. */
function Recents({
  list,
  pathname,
  search,
}: {
  list: readonly Recent[];
  pathname: string | null;
  search: string;
}) {
  const here = `${pathname ?? ""}${search ? `?${search}` : ""}`;
  if (!list.length) return null;
  return (
    <div
      className={styles.section}
      role="group"
      aria-label="Recent"
      data-calm-section="recents"
    >
      <p className={styles.sectionTitle} aria-hidden="true">
        Recent
      </p>
      {list.map((recent) => {
        const Icon = RECENT_ICONS[recent.kind] ?? FileText;
        return (
          <ScreenLink
            data-sx-feature="shell_recents_item_open"
            key={recent.href}
            className={styles.row}
            href={recent.href}
            prefetch={false}
            data-calm-row={`recents:${recent.kind}`}
            aria-current={recent.href === here ? "page" : undefined}
          >
            <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className={styles.rowLabel}>{recent.title}</span>
            <span className={styles.rowAge}>{recentAge(recent.at)}</span>
          </ScreenLink>
        );
      })}
    </div>
  );
}

function Row({
  section,
  item,
  here,
  onAddLead,
  waiting,
}: {
  section: string;
  item: CalmItem;
  here: boolean;
  onAddLead?: () => void;
  waiting?: number;
}) {
  const Icon = item.sub ? null : ICONS[`${section}:${item.key}`];
  const body = (
    <>
      {Icon ? <Icon size={16} strokeWidth={1.75} aria-hidden="true" /> : null}
      <span className={styles.rowLabel}>{item.label}</span>
      {/* How many wait there; nothing waiting says nothing. */}
      {waiting ? (
        <span className={styles.rowChip}>
          {waiting.toLocaleString("en-IN")}
        </span>
      ) : null}
      {item.readOnly && waiting === undefined ? (
        <span className={styles.rowChip}>Read only</span>
      ) : null}
    </>
  );
  if (item.action === "add-lead" && onAddLead)
    return (
      <button
        data-sx-feature="shell_calm_add_lead"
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
      data-sx-feature="shell_section_item_open"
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
  duplicates,
  recents = null,
  list = null,
  peek = null,
  onPointerEnter,
  onPointerLeave,
}: CalmPanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const lit = litItem(sections, pathname, search);
  const waits: Record<string, number | undefined> = {
    "leads:older": older,
    "leads:duplicates": duplicates,
  };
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
  const pages = sections.map((section, index) => (
    <div
      key={`${peek ?? ""}:${section.key}`}
      className={styles.section}
      role="group"
      aria-label={section.title}
      data-calm-section={section.key}
      data-lead={index === 0 ? "" : undefined}
    >
      <p className={styles.sectionTitle} aria-hidden="true">
        {section.title}
      </p>
      {section.note ? <p className={styles.note}>{section.note}</p> : null}
      {section.items.map((item) => (
        <Fragment key={item.key}>
          {item.group ? (
            <p className={styles.groupTitle} aria-hidden="true">
              {item.group}
            </p>
          ) : null}
          <Row
            section={section.key}
            item={item}
            here={lit === `${section.key}:${item.key}`}
            onAddLead={onAddLead}
            waiting={waits[`${section.key}:${item.key}`]}
          />
        </Fragment>
      ))}
      {section.key === "results" ? extra : null}
    </div>
  ));
  return (
    <div
      ref={panel}
      id="sales-xray-sidebar-panel"
      className={styles.panel}
      data-calm-panel=""
      data-collapsed={collapsed ? "" : undefined}
      data-peek={peek ?? undefined}
      inert={collapsed && !peek}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {head ? <div className={styles.panelHead}>{head}</div> : null}
      {list ? list(pages) : pages}
      {recents ? (
        <Recents
          key={`recents:${peek ?? ""}`}
          list={recents}
          pathname={pathname}
          search={search}
        />
      ) : null}
      {sections.some((section) => section.key === "shortcuts") ? (
        <div data-calm-home-panel="" />
      ) : null}
      {setupHref ? (
        <div className={styles.panelFoot}>
          <ScreenLink
            data-sx-feature="shell_calm_setup_guide"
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
