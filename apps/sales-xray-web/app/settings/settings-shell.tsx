"use client";

/**
 * The Settings frame (owner, 20 Oct): the settings down the side on a
 * computer; on a phone the list first, then one setting with a way back.
 * Every setting is its own address, so Back, refresh and shared links work.
 *
 * One map (22 Dec 2026): the side list is the same cards, in the same order,
 * with the same names, pictures and colours as Settings itself
 * (settings-map.ts), and says which ones still wait for you.
 *
 * A setting's frame is one title row: the way back, its name and a tiny chip
 * saying who it affects. No second "Settings" over it.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { ChevronLeft, LayoutGrid } from "lucide-react";

import {
  groupBySlug,
  groupScope,
  isSettingsSection,
  sectionById,
  type SettingsGroup,
  type SettingsSectionId,
} from "./settings-sections";
import {
  cardName,
  cardsFor,
  isSwitch,
  MAP_SIDE,
  MAP_SIDE_PERSONAL,
  settingIcon,
  settingTone,
} from "./settings-map";
import { settingOpened, useWaitingSettings } from "./settings-values";
import { subScreenAt } from "./settings-subscreens";
import { ScopeChip } from "./scope-chip";
import { SettingsHub, useHubKind, useInOrganisation } from "./settings-hub";
import { useCanHere } from "../workspace-role";
import { SettingsStack } from "./settings-stack";
import styles from "./settings-shell.module.css";

export { useInOrganisation };

export function currentSection(
  pathname: string | null,
): SettingsSectionId | null {
  const id = (pathname ?? "").split("/")[2] ?? null;
  return isSettingsSection(id) ? id : null;
}

/** The group a /settings/group/<slug> address opens; null elsewhere. */
export function currentGroup(pathname: string | null): SettingsGroup | null {
  const [, root, group, slug] = (pathname ?? "").split("/");
  return root === "settings" && group === "group" ? groupBySlug(slug) : null;
}

/**
 * While a section or group page shows its own title row, the phone's page row
 * from the app frame ("Settings") steps aside (sx-redesign: no second
 * "Settings" over the section's name).
 */
export const OWN_TITLE_ATTRIBUTE = "data-sx-settings-own-title";

function useOwnTitle(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const html = document.documentElement;
    html.setAttribute(OWN_TITLE_ATTRIBUTE, "");
    return () => html.removeAttribute(OWN_TITLE_ATTRIBUTE);
  }, [on]);
}

/** Every setting down the side: the cards of Settings, one under another. */
function SideList({ current }: { current: SettingsSectionId | null }) {
  const canHere = useCanHere();
  const kind = useHubKind();
  const inOrganisation = useInOrganisation();
  const waiting = useWaitingSettings();
  const cards = useMemo(
    () =>
      cardsFor(kind === "owner" ? MAP_SIDE : MAP_SIDE_PERSONAL, (id) => {
        // Only pages stand here: the list holds its own switches.
        if (isSwitch(id)) return false;
        const { needs, org } = sectionById(id);
        return (!org || inOrganisation) && (!needs || canHere(needs) === true);
      }),
    [canHere, inOrganisation, kind],
  );
  // The one you are on is in view, however far down the list it stands.
  const lit = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const row = lit.current;
    const list = row?.closest("nav");
    if (!row || !list) return;
    const box = list.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    const room = 28;
    if (at.top < box.top + room) list.scrollTop -= box.top + room - at.top;
    else if (at.bottom > box.bottom - room)
      list.scrollTop += at.bottom - box.bottom + room;
  }, [cards, current]);
  return cards.map((card) => (
    <section
      key={cardName(card)}
      className={styles.group}
      aria-label={cardName(card)}
    >
      <h2>{cardName(card)}</h2>
      <ul>
        {card.ids.map((id) => {
          if (isSwitch(id)) return null;
          const Icon = settingIcon(id);
          const value = waiting[id];
          return (
            <li key={id} ref={current === id ? lit : undefined}>
              <Link
                data-sx-feature="settings_shell_settings_open"
                href={`/settings/${id}`}
                className={styles.item}
                aria-current={current === id ? "page" : undefined}
              >
                <span
                  className={styles.icon}
                  data-tone={settingTone(id)}
                  aria-hidden="true"
                >
                  <Icon size={14} strokeWidth={2.1} />
                </span>
                <span className={styles.label}>{sectionById(id).label}</span>
                {value ? (
                  <span className={styles.wants}>{value.text}</span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  ));
}

/**
 * One screen of Settings: its title row (the way back, the name; on a
 * computer who it affects and one line too) and what it holds.
 */
function ScreenFrame({
  path,
  onTop,
  children,
}: {
  path: string;
  onTop: boolean;
  children: ReactNode;
}) {
  const current = currentSection(path);
  const group = current ? null : currentGroup(path);
  // What its row says is read again on the way back.
  useEffect(() => {
    if (current && onTop) settingOpened(current);
  }, [current, onTop]);
  const section = current ? sectionById(current) : null;
  const inside = subScreenAt(path);
  // One step up from an app's own part is the app; from the app, the section.
  const above = inside ? path.slice(0, path.lastIndexOf("/")) : null;
  const inOrganisation = useInOrganisation();
  // The section it opens inside says who it is for (Privacy in Phone & alerts).
  const home = section?.within ? sectionById(section.within) : section;
  // Settings itself lists every section, on a phone and on a computer, so it
  // is the one step up from each.
  const back = { href: "/settings", label: "Back to Settings" };
  const title =
    section && home
      ? {
          name: inside?.title ?? section.label,
          scope: groupScope(home.group, inOrganisation),
          back: inside
            ? {
                href: above ?? `/settings/${section.id}`,
                label: `Back to ${subScreenAt(above)?.title ?? section.label}`,
              }
            : back,
        }
      : group
        ? {
            name: group,
            scope: groupScope(group, inOrganisation),
            back: { href: "/settings", label: "Back to Settings" },
          }
        : null;
  return (
    <div className={styles.content} id={onTop ? "settings-content" : undefined}>
      {title ? (
        // One row: the way back, the name, who it affects.
        <header className={styles.header}>
          <div className={styles.titleRow}>
            <Link
              data-sx-feature="settings_shell_back"
              href={title.back.href}
              className={styles.back}
              aria-label={title.back.label}
              title={title.back.label}
              data-settings-back=""
              data-inside={inside ? "" : undefined}
            >
              <ChevronLeft size={24} aria-hidden="true" />
            </Link>
            <h1 tabIndex={-1}>{title.name}</h1>
            {/* Delete holds the companies and the account: no one scope is true. */}
            {current === "delete" ? null : (
              <span className={styles.scope}>
                <ScopeChip
                  scope={title.scope}
                  short
                  ownDevice={current === "app-updates"}
                />
              </span>
            )}
          </div>
        </header>
      ) : null}
      {children}
    </div>
  );
}

const drawFrame = (path: string, content: ReactNode, onTop: boolean) => (
  <ScreenFrame path={path} onTop={onTop}>
    {content}
  </ScreenFrame>
);

export function SettingsShell({
  children,
  routePath,
}: {
  children: ReactNode;
  /**
   * The address the router drew `children` for (layout.tsx). With it, a phone
   * slides between screens by itself (settings-stack.tsx); without it (an
   * outline, a preview) `children` is the one screen.
   */
  routePath?: string | null;
}) {
  const pathname = usePathname();
  const current = currentSection(pathname);
  const group = current ? null : currentGroup(pathname);
  useOwnTitle(Boolean(current || group));
  return (
    <div
      className={styles.shell}
      data-section={current ?? (group ? "group" : "index")}
    >
      <nav className={styles.nav} aria-label="Settings sections">
        <Link
          data-sx-feature="settings_shell_all_settings"
          href="/settings"
          className={styles.navTitle}
          aria-current={current || group ? undefined : "page"}
        >
          <span className={styles.icon} aria-hidden="true">
            <LayoutGrid size={14} strokeWidth={2.1} />
          </span>
          All settings
        </Link>
        <SideList current={current} />
      </nav>
      <SettingsStack routePath={routePath} frame={drawFrame}>
        {children}
      </SettingsStack>
    </div>
  );
}

/** Settings itself: the hub for whoever opened it (settings-hub.tsx). */
export function SettingsOverview() {
  return <SettingsHub />;
}
