// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import {
  AudioLines,
  Bug,
  ChevronDown,
  ChevronUp,
  CircleQuestionMark,
  ClipboardCheck,
  Eye,
  EyeOff,
  Grid2X2,
  Keyboard,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Star,
  UserRound,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { AccountAvatarImage } from "../speaker-avatar";
import { accountInitials } from "../shell/account-initials";
import { openBugReport } from "../bug-report/open";
import { useFreshBadge } from "./fresh-badge";
import { can } from "../organisation/roles";
import { useReviewBadge } from "../review/review-badge";
import { useAppRouter } from "../shell/app-router";
import { leaveTo } from "../shell/leave-to";
import { prefetchPlace } from "../shell/route-prefetch";
import { ScreenLink } from "../shell/screen-link";
import { OPEN_ADD_EVENT, OPEN_SWITCHER_EVENT } from "../shell/shell-store";
import type { Command } from "../ui/command-bar";
import { AppsLauncher } from "./apps-launcher";
import { DesktopPalette, type PaletteEntry } from "./desktop-palette";
import { searchDesktopRecords } from "./find-records";
import { useDesktopRecentItems } from "./recents";
import { ShortcutSheet } from "./shortcut-sheet";
import type { CalmOptions, CalmViewer } from "./route-map";
import {
  activeNav,
  desktopGroups,
  groupOpen,
  groupOrder,
  hiddenOf,
  moveGroup,
  NAV_PREFS_KEY,
  pagesIn,
  pinsOf,
  prefsFrom,
  toggleHidden,
  togglePin,
  type NavGroup,
  type NavGroupKey,
  type NavPage,
  type NavPrefs,
} from "./nav-catalog";
import {
  clickOpens,
  headKey,
  hoverCapable,
  hoverIntent,
  HOVER_MEDIA,
  railKey,
  REDUCED_MEDIA,
  type HoverFrom,
} from "./sidebar-hover";
import { Fold, itemKeys, RailFlyout, useMatch } from "./sidebar-fold";
import { SidebarTooltip } from "./sidebar-tooltip";
import { installMenuKeys } from "./menu-keys";
import styles from "./shell.module.css";
import navCss from "./nav.module.css";

const PANEL_KEY = "sx.vshell.panel";
const PANEL_ID = "sx-vshell-panel";

function loadPrefs(): NavPrefs {
  try {
    return prefsFrom(JSON.parse(localStorage.getItem(NAV_PREFS_KEY) ?? "{}"));
  } catch {
    return {};
  }
}

function loadPanel(): "auto" | "open" | "closed" {
  try {
    const saved = localStorage.getItem(PANEL_KEY);
    if (saved === "open" || saved === "closed") return saved;
  } catch {}
  return "auto";
}

type Props = {
  viewer: CalmViewer;
  options: CalmOptions;
  pathname: string | null;
  workspace: (rail: boolean) => ReactNode;
  railWorkspace: ReactNode;
  unreadChats: number;
  leadsLive: boolean;
  reviewLive: boolean;
  onSearch: () => void;
  searchOpen: boolean;
  find?: {
    closeSearch: () => void;
    commands: readonly Command[];
    search: (query: string, signal: AbortSignal) => Promise<Command[]>;
    identity: string | null;
    recentScope: string | null;
    workspaces: readonly Command[];
  };
  shortcut: string;
  onNews?: (anchor: HTMLElement) => void;
  newsCount: number;
  bell: ReactNode;
  account: {
    name: string | null;
    email: string | null;
    photoUrl?: string | null;
    open: boolean;
    onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  } | null;
  recents: ReactNode;
  needsReview: number;
};

function Count({ count, rail = false }: { count: number; rail?: boolean }) {
  if (!count) return null;
  const max = rail ? 99 : 9;
  return (
    <span className={rail ? styles.railBadge : styles.count} aria-hidden="true">
      {count > max ? max + "+" : count}
    </span>
  );
}

function Sidebar({
  viewer,
  options,
  pathname,
  search,
  workspace,
  railWorkspace,
  unreadChats,
  leadsLive,
  reviewLive,
  onSearch,
  searchOpen,
  find,
  shortcut,
  onNews,
  newsCount,
  bell,
  account,
  recents,
  needsReview,
}: Props & { search: string }) {
  const { kind, role } = viewer;
  const { homeHref, uploadHref } = options;
  const router = useAppRouter();
  const go = useCallback((href: string) => leaveTo(href, router), [router]);
  const [overlay, setOverlay] = useState<"apps" | "shortcuts" | null>(null);
  if (searchOpen && overlay !== null) setOverlay(null);
  const closeOverlay = useCallback(() => setOverlay(null), []);
  const findEnabled = !!find && kind !== "guest";
  const closeSearch = find?.closeSearch;
  const searchSource = find?.search;
  const identity = find?.identity ?? null;
  const seePeople = kind === "organisation" && can(role, "team.view");
  const searchRecords = useCallback(
    async (query: string, signal: AbortSignal) => {
      const [base, records] = await Promise.all([
        searchSource?.(query, signal) ?? [],
        searchDesktopRecords({
          query,
          signal,
          identity,
          people: seePeople,
          go,
        }),
      ]);
      return [...base, ...records];
    },
    [go, identity, searchSource, seePeople],
  );
  const recentItems = useDesktopRecentItems(find?.recentScope);
  const { due, late, tasks } = useFreshBadge(
    leadsLive,
    can(role, "leads.work"),
  );
  const review = useReviewBadge(reviewLive);
  const groups = useMemo(() => {
    const list = desktopGroups({ kind, role }, { homeHref, uploadHref });
    const results = list.find((group) => group.key === "results");
    const reviewHref = review?.reviewer ? "/review" : "/review/figures";
    if (results && (review?.reviewer || review?.metrics))
      results.items.push({
        key: "review",
        href: reviewHref,
        label: "Review",
        Icon: ClipboardCheck,
        group: "results",
        blurb: "Review calls waiting for a second look",
        also: [reviewHref + "/*"],
      });
    return list;
  }, [kind, role, homeHref, uploadHref, review?.reviewer, review?.metrics]);
  const active = activeNav(groups, pathname, search);
  const activeKey = active.group?.key;
  const [pending, setPending] = useState<{
    from: string;
    key: NavGroupKey;
  } | null>(null);
  const address = pathname + "?" + search;
  const litKey = pending?.from === address ? pending.key : activeKey;
  if (pending && pending.from !== address) setPending(null);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [editing, setEditing] = useState(false);
  const [panel, setPanel] = useState(loadPanel);
  const wide = useMatch("(min-width: 1280px)");
  const collapsed =
    panel === "closed" ||
    (panel === "auto" && (!wide || activeKey === "chats"));
  const rail = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const canHover = useMatch(HOVER_MEDIA);
  const lessMotion = useMatch(REDUCED_MEDIA);
  const [peeks, setPeeks] = useState<readonly NavGroupKey[]>([]);
  const [railPeeks, setRailPeeks] = useState<readonly NavGroupKey[]>([]);
  const [flyoutFocus, setFlyoutFocus] = useState(false);
  const [intent] = useState(() =>
    hoverIntent<NavGroupKey>({
      onChange: setPeeks,
      rank: (key) =>
        Array.from(
          document.querySelectorAll<HTMLElement>(`#${PANEL_ID} [data-group]`),
        ).findIndex((element) => element.dataset.group === key),
    }),
  );
  const [railIntent] = useState(() =>
    hoverIntent<NavGroupKey>({ onChange: setRailPeeks, rank: () => 0 }),
  );
  const flyoutKey = editing ? null : (railPeeks[0] ?? null);
  const flyout = groups.find((group) => group.key === flyoutKey);
  const hidden = hiddenOf(prefs, role);
  const pins = pinsOf(prefs, role);
  const allPages = groups.flatMap(pagesIn);
  const ordered = groupOrder(prefs).flatMap((key) => {
    const group = groups.find((item) => item.key === key);
    return group ? [group] : [];
  });
  const pinned = pins.flatMap((href) => {
    const page = allPages.find((item) => item.href === href);
    return page && !(page.href === active.page?.href && page.subPlaces?.length)
      ? [page]
      : [];
  });
  const sources = allPages.filter(
    (page, index) =>
      allPages.findIndex((row) => row.href === page.href) === index,
  );
  const palettePages: PaletteEntry[] = sources.map((page) => ({
    id: `go:${page.href}`,
    group:
      page.group === "manage"
        ? "Settings"
        : page.group === "ask"
          ? "Ask Dipak"
          : "Go to",
    label: page.label,
    hint: [
      groups.find((group) => group.key === page.group)?.label,
      page.cluster,
      page.parent && sources.find((other) => other.key === page.parent)?.label,
    ]
      .filter(Boolean)
      .join(" › "),
    keywords: [page.blurb, ...(page.words ?? [])].join("|"),
    parent: page.parent,
    readOnly: page.readOnly,
    icon: <page.Icon size={16} aria-hidden="true" />,
    run: () => go(page.href),
  }));
  const openSwitcher = () =>
    window.dispatchEvent(new Event(OPEN_SWITCHER_EVENT));
  const openNew = () => window.dispatchEvent(new Event(OPEN_ADD_EVENT));
  const paletteEntries: PaletteEntry[] = [
    ...palettePages,
    ...(find?.commands ?? [])
      .filter((item) => {
        if (item.id === "add:lead") return can(role, "leads.work");
        if (item.group === "Actions") return true;
        if (
          item.group !== "Settings" ||
          ![
            "settings:/settings",
            "settings:/settings/profile",
            "settings:/settings/selling",
            "settings:/settings/notifications",
            "settings:/settings/help",
          ].includes(item.id)
        )
          return false;
        return !palettePages.some(
          (entry) => entry.id === item.id.replace("settings:", "go:"),
        );
      })
      .map((item) =>
        item.id === "add:call" ? { ...item, label: "Upload calls" } : item,
      ),
    {
      id: "vshell:new",
      group: "Actions",
      label: "New",
      icon: <Plus size={16} />,
      run: openNew,
    },
    {
      id: "vshell:switch",
      group: "Workspace",
      label: "Switch workspace",
      keywords: "workspace|switch|personal|वर्कस्पेस|बदलें|बदला",
      icon: <Grid2X2 size={16} />,
      run: openSwitcher,
    },
    {
      id: "vshell:shortcuts",
      group: "Help",
      label: "Keyboard shortcuts",
      icon: <Keyboard size={16} />,
      run: () => setOverlay("shortcuts"),
    },
    {
      id: "vshell:report",
      group: "Help",
      label: "Report a problem",
      keywords: "bug|issue|problem|समस्या|अडचण",
      icon: <Bug size={16} />,
      run: () => openBugReport(),
    },
    ...(find?.workspaces ?? []),
  ];
  const launcherRecents = recentItems.map((item) => ({
    href: item.href,
    title: item.title,
    Icon: { call: AudioLines, chat: MessagesSquare, lead: UserRound }[
      item.kind
    ],
  }));
  const recentEntries: PaletteEntry[] = launcherRecents.map(
    ({ href, title, Icon }) => ({
      id: `recent:${href}`,
      group: "Recent",
      label: title,
      icon: <Icon size={16} />,
      run: () => go(href),
    }),
  );
  const suggested = [
    "add:lead",
    "add:call",
    "vshell:new",
    "vshell:switch",
    "vshell:shortcuts",
  ].flatMap((id) => {
    const entry = paletteEntries.find((item) => item.id === id);
    return entry ? [{ ...entry, group: "Suggested" }] : [];
  });

  useEffect(installMenuKeys, []);
  useEffect(
    () => () => {
      intent.dispose();
      railIntent.dispose();
    },
    [intent, railIntent],
  );
  useEffect(() => {
    intent.clear();
    railIntent.clear();
  }, [intent, railIntent, address, collapsed, editing, searchOpen, overlay]);
  useEffect(() => {
    if (!findEnabled) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey
      )
        return;
      if (
        event.ctrlKey &&
        event.shiftKey &&
        !event.metaKey &&
        event.key.toLowerCase() === "o"
      ) {
        event.preventDefault();
        closeOverlay();
        closeSearch?.();
        window.dispatchEvent(new Event(OPEN_SWITCHER_EVENT));
        return;
      }
      if (
        event.ctrlKey ||
        event.metaKey ||
        (event.shiftKey && event.key !== "?") ||
        overlay ||
        searchOpen
      )
        return;
      if (
        (event.target as HTMLElement | null)?.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog[open], [role="dialog"]',
        )
      )
        return;
      if (event.key === "?") {
        event.preventDefault();
        setOverlay("shortcuts");
      } else if (event.key === "/") {
        event.preventDefault();
        onSearch();
      } else if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        window.dispatchEvent(new Event(OPEN_ADD_EVENT));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeOverlay, closeSearch, findEnabled, onSearch, overlay, searchOpen]);
  useEffect(() => {
    if (!flyout) return;
    const root = document.documentElement;
    root.setAttribute("data-sx-rail-flyout", "");
    return () => root.removeAttribute("data-sx-rail-flyout");
  }, [flyout]);
  useEffect(() => {
    if (collapsed) return;
    const timer = window.setTimeout(
      () =>
        panelRef.current
          ?.querySelector('[aria-current="page"]')
          ?.scrollIntoView?.({ block: "nearest" }),
      60,
    );
    return () => window.clearTimeout(timer);
  }, [address, collapsed]);

  function savePrefs(next: NavPrefs) {
    setPrefs(next);
    try {
      localStorage.setItem(NAV_PREFS_KEY, JSON.stringify(next));
    } catch {}
  }

  function togglePanel() {
    const next = collapsed ? "open" : "closed";
    setPanel(next);
    try {
      localStorage.setItem(PANEL_KEY, next);
    } catch {}
  }
  const latestToggle = useRef(togglePanel);
  useEffect(() => {
    latestToggle.current = togglePanel;
  });
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        event.key === "Escape" &&
        (intent.open.length || railIntent.open.length) &&
        !(event.target as HTMLElement | null)?.closest("[data-sx-flyout]")
      ) {
        intent.clear();
        railIntent.clear();
        return;
      }
      if (event.key !== "[" || event.ctrlKey || event.metaKey || event.altKey)
        return;
      if (
        (event.target as HTMLElement | null)?.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog[open], [role="dialog"]',
        )
      )
        return;
      event.preventDefault();
      latestToggle.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [intent, railIntent]);

  const railIcon = (key: NavGroupKey) =>
    document.querySelector<HTMLElement>(
      `#sx-vshell-rail [data-sx-rail="${key}"]`,
    );
  const counts = (page: NavPage) => {
    if (page.group === "tasks" && tasks) {
      if (page.key === "overdue") return tasks.overdue ?? 0;
      if (page.key === "upcoming") return tasks.upcoming ?? 0;
      if (page.key === "tasks") return tasks.today ?? 0;
    }
    if (page.group === "leads" && (!page.parent || page.key === "to-call"))
      return due;
    if (page.group === "chats") return unreadChats;
    if (page.group === "calls" && page.key === "review") return needsReview;
    if (page.group === "results" && page.key === "review")
      return review?.waiting ?? 0;
    return 0;
  };
  const groupCount = (group: NavGroup) =>
    group.key === "tasks"
      ? (tasks?.today ?? 0) + (tasks?.overdue ?? 0)
      : group.key === "leads"
        ? due
        : pagesIn(group).reduce((sum, page) => sum + counts(page), 0);
  // A pin owns its row above the groups. The main row stays visible while it
  // hosts the current page's sub-places.
  const keep = (page: NavPage) =>
    editing ||
    page.href === active.page?.href ||
    page.href === active.sub?.href ||
    !hidden.includes(page.href);
  const isCurrent = (page: NavPage) =>
    page.href === (active.sub ?? active.page)?.href;
  function openLink(key: NavGroupKey, href: string) {
    intent.clear();
    railIntent.clear();
    setFlyoutFocus(false);
    if (
      href !==
      window.location.pathname + window.location.search + window.location.hash
    )
      setPending({ from: address, key });
    if (prefs.open?.[key] === false)
      savePrefs({ ...prefs, open: { ...prefs.open, [key]: true } });
  }

  const peekFrom = (key: NavGroupKey, from: HoverFrom) => {
    const hover = from === "rail" ? railIntent : intent;
    return {
      onPointerEnter: (event: PointerEvent<HTMLElement>) => {
        if (!editing && hoverCapable(event.pointerType, canHover)) {
          hover.enter(key, from);
          if (from === "rail" && router) {
            const target = groups.find((group) => group.key === key);
            if (target) prefetchPlace(router, target.main.href, true);
          }
        }
      },
      onPointerLeave: (event: PointerEvent<HTMLElement>) => {
        if (hoverCapable(event.pointerType, canHover)) hover.leave();
      },
    };
  };
  function railKeys(key: NavGroupKey, event: KeyboardEvent<HTMLElement>) {
    if (
      editing ||
      railKey(event.key) !== "open" ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    event.preventDefault();
    railIntent.show(key);
    setFlyoutFocus(true);
  }
  const setGroupOpen = (key: NavGroupKey, open: boolean) => {
    intent.drop(key);
    savePrefs({ ...prefs, open: { ...prefs.open, [key]: open } });
  };

  function renderRail(group: NavGroup) {
    const { key, label, main, Icon } = group;
    const count = groupCount(group);
    const detail =
      key === "chats" ? "unread" : key === "leads" ? "to call" : "waiting";
    const name = count ? `${label}, ${count} ${detail}` : label;
    return (
      <SidebarTooltip key={key} content={name} active hoverEnabled={canHover}>
        <ScreenLink
          href={main.href}
          prefetch={false}
          className={styles.railButton}
          aria-label={name}
          aria-current={litKey === key ? "page" : undefined}
          aria-expanded={flyoutKey === key}
          aria-controls={flyoutKey === key ? `sx-flyout-${key}` : undefined}
          data-flyout-open={flyoutKey === key ? "" : undefined}
          data-sx-rail={key}
          data-late={key === "leads" && late > 0 ? "" : undefined}
          {...peekFrom(key, "rail")}
          onKeyDown={(event) => railKeys(key, event)}
          onNavigate={() => openLink(key, main.href)}
        >
          <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
          <Count count={count} rail />
        </ScreenLink>
      </SidebarTooltip>
    );
  }

  function renderPage(page: NavPage, pinnedRow = false) {
    const { href, label, Icon, group, parent } = page;
    const hiddenRow = hidden.includes(href);
    return (
      <div
        key={href}
        className={navCss.item}
        data-hidden={editing && hiddenRow ? "" : undefined}
      >
        <ScreenLink
          href={href}
          prefetch={false}
          className={styles.sectionLink}
          data-sx-page={href}
          data-sub={parent && !pinnedRow ? "" : undefined}
          data-parent={
            page.href === active.page?.href && active.sub ? "" : undefined
          }
          aria-current={isCurrent(page) ? "page" : undefined}
          title={page.blurb}
          onNavigate={() => openLink(group, href)}
        >
          {parent && !pinnedRow ? null : (
            <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
          <span>{label}</span>
          <Count count={counts(page)} />
          {page.readOnly ? <small>Read only</small> : null}
        </ScreenLink>
        {editing ? (
          <>
            <button
              type="button"
              className={navCss.editBtn}
              aria-label={`Pin ${label}`}
              aria-pressed={pins.includes(href)}
              onClick={() => savePrefs(togglePin(prefs, role, href))}
            >
              <Star size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={navCss.editBtn}
              aria-label={`${hiddenRow ? "Show" : "Hide"} ${label}`}
              onClick={() => savePrefs(toggleHidden(prefs, role, href))}
            >
              {hiddenRow ? (
                <EyeOff size={14} aria-hidden="true" />
              ) : (
                <Eye size={14} aria-hidden="true" />
              )}
            </button>
          </>
        ) : null}
      </div>
    );
  }

  function renderGroup(group: NavGroup, index: number) {
    const { key, label, Icon } = group;
    // Settings already has its own section list. Keep the shell's Manage
    // group folded there unless the person explicitly opens it.
    const besideSettingsList =
      key === "manage" &&
      (pathname === "/manage" ||
        pathname === "/settings" ||
        pathname?.startsWith("/settings/") ||
        (pathname === "/organisation" &&
          new URLSearchParams(search).get("tab") === "analytics"));
    const pinnedOpen = besideSettingsList
      ? prefs.open?.manage === true
      : groupOpen(prefs, role, key, litKey === key, litKey === "home");
    const peeked = !editing && !collapsed && !pinnedOpen && peeks.includes(key);
    const open = editing || pinnedOpen || peeked;
    const headId = `sx-group-${key}`;
    const head = () =>
      panelRef.current?.querySelector<HTMLButtonElement>(`#${headId}`)?.focus();
    const inPanel = (page: NavPage) =>
      keep(page) && (editing || !pinned.some((pin) => pin.href === page.href));
    const rows = group.items.filter(inPanel);
    return (
      <div
        key={key}
        className={navCss.group}
        data-group={key}
        data-peek={peeked ? "" : undefined}
        {...peekFrom(key, "panel")}
        onFocus={() => {
          if (peeked) intent.hold(key);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            intent.hold(null);
        }}
      >
        <div className={navCss.item}>
          <button
            type="button"
            className={navCss.groupHead}
            id={headId}
            aria-expanded={open}
            disabled={editing}
            data-active={litKey === key ? "" : undefined}
            onClick={(event) =>
              setGroupOpen(key, clickOpens(open, peeked, event.detail > 0))
            }
            onKeyDown={(event) => {
              const action = headKey(event.key, open);
              if (!action || event.altKey || event.ctrlKey || event.metaKey)
                return;
              event.preventDefault();
              if (action === "first")
                event.currentTarget
                  .closest("[data-group]")
                  ?.querySelector<HTMLAnchorElement>("nav a[href]")
                  ?.focus();
              else setGroupOpen(key, action === "open");
            }}
          >
            <Icon size={15} strokeWidth={1.9} aria-hidden="true" />
            <span className={navCss.groupLabel}>{label}</span>
            {!open ? <Count count={groupCount(group)} /> : null}
            <ChevronDown size={14} className={navCss.chev} aria-hidden="true" />
          </button>
          {editing && key !== "manage"
            ? ([-1, 1] as const).map((by) => {
                const adjacent = ordered[index + by];
                const Arrow = by < 0 ? ChevronUp : ChevronDown;
                return (
                  <button
                    type="button"
                    key={by}
                    className={navCss.editBtn}
                    disabled={!adjacent || adjacent.key === "manage"}
                    aria-label={`Move ${label} ${by < 0 ? "up" : "down"}`}
                    onClick={() =>
                      savePrefs(
                        moveGroup(
                          prefs,
                          key,
                          by,
                          ordered.map((item) => item.key),
                        ),
                      )
                    }
                  >
                    <Arrow size={15} aria-hidden="true" />
                  </button>
                );
              })
            : null}
        </div>
        <Fold open={open} instant={lessMotion}>
          <nav
            aria-labelledby={headId}
            className={navCss.groupItems}
            onKeyDown={(event) => itemKeys(event, false, head)}
          >
            {rows.map((page, rowIndex) => (
              <div key={page.href}>
                {page.cluster &&
                page.cluster !== rows[rowIndex - 1]?.cluster ? (
                  <p className={navCss.clusterTitle}>{page.cluster}</p>
                ) : null}
                {renderPage(page)}
                {editing || active.page?.href === page.href
                  ? page.subPlaces
                      ?.filter(inPanel)
                      .map((sub) => renderPage(sub))
                  : null}
              </div>
            ))}
          </nav>
        </Fold>
      </div>
    );
  }

  const flyoutRows = flyout ? pagesIn(flyout).filter(keep) : [];
  const bare = flyoutRows.length === 1;
  const manage = groups.find((group) => group.key === "manage");
  return (
    <div
      className={styles.sidebar}
      data-sx-vshell=""
      data-folded={collapsed ? "" : undefined}
    >
      <div className={styles.rail} id="sx-vshell-rail" ref={rail}>
        <div className={styles.stripTop}>
          {collapsed && kind !== "guest" ? workspace(true) : railWorkspace}
        </div>
        <nav className={styles.stripNav} aria-label="Main sections">
          {groups.filter((group) => group.key !== "manage").map(renderRail)}
        </nav>
        <div className={styles.stripBottom}>
          {collapsed ? (
            <>
              {kind !== "guest" ? (
                <SidebarTooltip content="Search" active hoverEnabled={canHover}>
                  <button
                    className={styles.railButton}
                    type="button"
                    onClick={onSearch}
                    aria-label="Search Sales X-Ray"
                    aria-haspopup="dialog"
                    aria-expanded={searchOpen}
                  >
                    <Search size={19} aria-hidden="true" />
                  </button>
                </SidebarTooltip>
              ) : null}
              <SidebarTooltip
                content="Open the menu"
                active
                hoverEnabled={canHover}
              >
                <button
                  className={styles.railButton}
                  type="button"
                  onClick={togglePanel}
                  aria-label="Expand sidebar navigation"
                  aria-expanded={false}
                  aria-controls={PANEL_ID}
                >
                  <PanelLeftOpen size={19} aria-hidden="true" />
                </button>
              </SidebarTooltip>
              {findEnabled ? (
                <SidebarTooltip
                  content="All apps"
                  active
                  hoverEnabled={canHover}
                >
                  <button
                    className={styles.railButton}
                    type="button"
                    aria-label="All apps"
                    aria-haspopup="dialog"
                    onClick={() => setOverlay("apps")}
                  >
                    <Grid2X2 size={19} aria-hidden="true" />
                  </button>
                </SidebarTooltip>
              ) : null}
            </>
          ) : null}
          {manage ? renderRail(manage) : null}
          {collapsed ? bell : null}
          {account ? (
            <button
              type="button"
              className={styles.railButton}
              aria-label="You"
              aria-haspopup="dialog"
              aria-expanded={account.open}
              onClick={account.onOpen}
            >
              <span className={styles.youMark} aria-hidden="true">
                <AccountAvatarImage photoUrl={account.photoUrl}>
                  {accountInitials(account.name, account.email) || (
                    <UserRound size={16} />
                  )}
                </AccountAvatarImage>
              </span>
            </button>
          ) : null}
        </div>
      </div>
      <div
        className={styles.panel}
        id={PANEL_ID}
        ref={panelRef}
        inert={collapsed}
        hidden={collapsed}
      >
        <div className={styles.panelHeader}>
          {!collapsed ? workspace(false) : null}
          <button
            type="button"
            className={styles.collapseBtn}
            aria-label="Collapse sidebar navigation"
            aria-expanded={!collapsed}
            aria-controls={PANEL_ID}
            onClick={togglePanel}
          >
            <PanelLeftClose size={16} aria-hidden="true" />
          </button>
        </div>
        {kind !== "guest" ? (
          <button
            type="button"
            className={styles.panelSearch}
            onClick={onSearch}
            aria-haspopup="dialog"
            aria-expanded={searchOpen}
            aria-keyshortcuts="Control+K Meta+K"
          >
            <Search size={15} aria-hidden="true" />
            <span>Search Sales X-Ray…</span>
            <kbd>{shortcut}</kbd>
          </button>
        ) : null}
        <div className={navCss.groups}>
          {pinned.length > 0 && !editing ? (
            <nav aria-label="Pinned pages">
              <p className={navCss.pinnedTitle}>
                <Star size={12} aria-hidden="true" />
                Pinned
              </p>
              {pinned.map((page) => renderPage(page, true))}
            </nav>
          ) : null}
          {ordered.map(renderGroup)}
        </div>
        <div className={navCss.foot}>
          {findEnabled && !editing ? (
            <button
              type="button"
              className={navCss.footBtn}
              aria-haspopup="dialog"
              onClick={() => setOverlay("apps")}
            >
              <Grid2X2 size={14} aria-hidden="true" /> All apps
            </button>
          ) : null}
          <button
            type="button"
            className={navCss.footBtn}
            onClick={() => setEditing(!editing)}
          >
            {editing ? (
              "Done"
            ) : (
              <>
                <Pencil size={14} aria-hidden="true" />
                Edit menu
              </>
            )}
          </button>
          {editing ? (
            <button
              type="button"
              className={navCss.footBtn}
              onClick={() => savePrefs({})}
            >
              Reset
            </button>
          ) : null}
        </div>
        <div className={styles.panelSlot} data-shell-sidebar />
        <div className={styles.panelSpacer} />
        {activeKey !== "manage" && activeKey !== "ask" ? recents : null}
        {kind !== "guest" ? (
          <div className={styles.panelUtilities}>
            {onNews ? (
              <SidebarTooltip
                content="What's new"
                active
                hoverEnabled={canHover}
              >
                <button
                  type="button"
                  aria-label="What's new"
                  className={styles.railButton}
                  onClick={(event) => onNews(event.currentTarget)}
                >
                  <Sparkles size={17} aria-hidden="true" />
                  <Count count={newsCount} rail />
                </button>
              </SidebarTooltip>
            ) : null}
            <SidebarTooltip
              content="Help & support"
              active
              hoverEnabled={canHover}
            >
              <ScreenLink
                href="/settings/help"
                aria-label="Help & support"
                className={styles.railButton}
              >
                <CircleQuestionMark size={17} aria-hidden="true" />
              </ScreenLink>
            </SidebarTooltip>
            {collapsed ? null : bell}
          </div>
        ) : null}
      </div>
      {findEnabled && searchOpen && closeSearch ? (
        <DesktopPalette
          close={closeSearch}
          entries={paletteEntries}
          recent={recentEntries}
          suggested={suggested}
          search={searchRecords}
        />
      ) : null}
      {findEnabled && !searchOpen && overlay === "apps" ? (
        <AppsLauncher
          groups={ordered}
          recents={launcherRecents}
          pins={pins}
          onPin={(href) => savePrefs(togglePin(prefs, role, href))}
          active={(active.sub ?? active.page)?.href}
          close={closeOverlay}
          onSearch={() => {
            closeOverlay();
            onSearch();
          }}
        />
      ) : null}
      {findEnabled && !searchOpen && overlay === "shortcuts" ? (
        <ShortcutSheet close={closeOverlay} />
      ) : null}
      {flyout && flyoutRows.length > 0 ? (
        <RailFlyout
          key={flyout.key}
          id={`sx-flyout-${flyout.key}`}
          label={flyout.label}
          icon={<flyout.Icon size={17} strokeWidth={1.8} />}
          count={groupCount(flyout)}
          compact={flyout.key === "manage"}
          bare={bare}
          anchor={railIcon(flyout.key)}
          focusFirst={flyoutFocus}
          onFocused={() => setFlyoutFocus(false)}
          instant={lessMotion}
          onPointerEnter={(event) => {
            if (hoverCapable(event.pointerType, canHover)) railIntent.stay();
          }}
          onPointerLeave={(event) => {
            if (hoverCapable(event.pointerType, canHover)) railIntent.leave();
          }}
          onFocusIn={() => railIntent.hold(flyout.key)}
          onFocusOut={() => railIntent.hold(null)}
          onLeave={(direction) => {
            railIntent.clear();
            setFlyoutFocus(false);
            const origin = railIcon(flyout.key);
            const focusable = Array.from(
              rail.current?.querySelectorAll<HTMLElement>("a[href], button") ??
                [],
            );
            const next = origin
              ? focusable[focusable.indexOf(origin) + 1]
              : null;
            (direction === "next" && next ? next : origin)?.focus({
              preventScroll: true,
            });
          }}
        >
          {flyoutRows.map((page, index) => (
            <div key={page.href}>
              {page.cluster &&
              page.cluster !== flyoutRows[index - 1]?.cluster ? (
                <p className={navCss.flyoutCluster}>{page.cluster}</p>
              ) : null}
              <ScreenLink
                href={page.href}
                prefetch={false}
                className={navCss.flyoutLink}
                data-bare={bare ? "" : undefined}
                aria-current={isCurrent(page) ? "page" : undefined}
                onNavigate={() => openLink(flyout.key, page.href)}
              >
                <page.Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                <span className={navCss.flyoutText}>
                  <b>{page.label}</b>
                  {flyout.key !== "manage" ? <small>{page.blurb}</small> : null}
                </span>
                <Count count={counts(page)} />
              </ScreenLink>
            </div>
          ))}
        </RailFlyout>
      ) : null}
    </div>
  );
}

function LiveSidebar(props: Props) {
  const search = useSearchParams()?.toString() ?? "";
  return <Sidebar {...props} search={search} />;
}

export function DesktopSidebar(props: Props) {
  return (
    <Suspense fallback={null}>
      <LiveSidebar {...props} />
    </Suspense>
  );
}
