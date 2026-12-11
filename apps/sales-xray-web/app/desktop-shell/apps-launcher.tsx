// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import { Search, Star, X, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { ScreenLink } from "../shell/screen-link";
import { FindDialog } from "./find-dialog";
import { findWithTypos } from "./find-ranking";
import { pagesIn, type NavGroup, type NavPage } from "./nav-catalog";
import styles from "./find.module.css";

export type LauncherRecent = { href: string; title: string; Icon: LucideIcon };

export function AppsLauncher({
  groups,
  recents,
  pins,
  onPin,
  active,
  close,
  onSearch,
}: {
  groups: readonly NavGroup[];
  recents: readonly LauncherRecent[];
  pins: readonly string[];
  onPin: (href: string) => void;
  active?: string;
  close: () => void;
  onSearch: () => void;
}) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState<NavGroup["key"] | undefined>(groups[0]?.key);
  const body = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLAnchorElement | null>(null);
  const jumping = useRef(0);
  const all = useMemo(
    () =>
      groups
        .flatMap(pagesIn)
        .filter(
          (entry, index, list) =>
            list.findIndex((page) => page.href === entry.href) === index,
        ),
    [groups],
  );
  const found = query.trim() ? findWithTypos(all, query).slice(0, 24) : null;
  const pinned = pins.flatMap((href) => {
    const entry = all.find((page) => page.href === href);
    return entry ? [entry] : [];
  });

  useEffect(() => {
    const box = body.current;
    if (!box || query.trim()) return;
    const onScroll = () => {
      if (Date.now() < jumping.current) return;
      const top = box.getBoundingClientRect().top;
      const sections = [
        ...box.querySelectorAll<HTMLElement>("[data-launcher-group]"),
      ];
      const current =
        sections
          .filter((section) => section.getBoundingClientRect().top - top < 48)
          .at(-1) ?? sections[0];
      setAt(
        groups.find((group) => group.key === current?.dataset.launcherGroup)
          ?.key,
      );
    };
    onScroll();
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => box.removeEventListener("scroll", onScroll);
  }, [groups, query]);

  const tile = (entry: NavPage, firstResult = false) => (
    <div
      key={entry.href}
      className={styles.tile}
      data-current={active === entry.href || undefined}
      data-find-area={entry.group}
    >
      <ScreenLink
        prefetch={false}
        href={entry.href}
        className={styles.tileLink}
        onNavigate={close}
        ref={firstResult ? first : undefined}
        aria-current={active === entry.href ? "page" : undefined}
      >
        <span className={styles.tileIcon}>
          <entry.Icon size={18} aria-hidden="true" />
        </span>
        <span className={styles.tileText}>
          <b>{entry.label}</b>
          <small>{entry.blurb}</small>
        </span>
      </ScreenLink>
      <button
        type="button"
        className={styles.pin}
        aria-pressed={pins.includes(entry.href)}
        aria-label={`${pins.includes(entry.href) ? "Unpin" : "Pin"} ${entry.label}`}
        onClick={() => onPin(entry.href)}
      >
        <Star size={14} aria-hidden="true" />
      </button>
    </div>
  );

  return (
    <FindDialog label="All apps" close={close} className={styles.launcher}>
      <header className={styles.launcherHead}>
        <h2>All apps</h2>
        <button type="button" aria-label="Close All apps" onClick={close}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <label className={`${styles.field} ${styles.launcherField}`}>
        <Search size={17} aria-hidden="true" />
        <input
          data-find-focus=""
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Find any page"
          placeholder="Find any page"
          autoComplete="off"
          onKeyDown={(event) => {
            if (event.key === "Enter" && found?.length) {
              event.preventDefault();
              first.current?.click();
            }
          }}
        />
      </label>
      {!found && recents.length ? (
        <section className={styles.recents} aria-label="Recent">
          <h3>Recent</h3>
          {recents.slice(0, 5).map(({ href, title, Icon }) => (
            <ScreenLink
              prefetch={false}
              href={href}
              key={href}
              onNavigate={close}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{title}</span>
            </ScreenLink>
          ))}
        </section>
      ) : null}
      <div
        className={styles.launcherMain}
        data-searching={found ? "" : undefined}
      >
        {!found ? (
          <nav className={styles.launcherGroups} aria-label="Groups">
            {groups.map((group) => (
              <button
                key={group.key}
                type="button"
                data-find-area={group.key}
                aria-current={at === group.key ? "true" : undefined}
                onClick={() => {
                  const box = body.current;
                  const section = box?.querySelector<HTMLElement>(
                    `[data-launcher-group="${group.key}"]`,
                  );
                  if (!box || !section) return;
                  setAt(group.key);
                  jumping.current = Date.now() + 900;
                  box.scrollTo({
                    top:
                      box.scrollTop +
                      section.getBoundingClientRect().top -
                      box.getBoundingClientRect().top -
                      4,
                    behavior: matchMedia("(prefers-reduced-motion: reduce)")
                      .matches
                      ? "auto"
                      : "smooth",
                  });
                }}
              >
                <span className={styles.groupMark}>
                  <group.Icon size={14} aria-hidden="true" />
                </span>
                {group.label}
              </button>
            ))}
          </nav>
        ) : null}
        <div className={styles.launcherBody} ref={body}>
          {found ? (
            found.length ? (
              <div className={styles.grid}>
                {found.map((entry, index) => tile(entry, index === 0))}
              </div>
            ) : (
              <div className={styles.launcherEmpty}>
                <p>No page called “{query.trim()}”.</p>
                <button type="button" onClick={onSearch}>
                  Search everything
                </button>
              </div>
            )
          ) : (
            <>
              {pinned.length ? (
                <section className={styles.launcherGroup} aria-label="Pinned">
                  <h3>
                    <Star size={16} aria-hidden="true" />
                    Pinned
                  </h3>
                  <div className={styles.grid}>
                    {pinned.map((entry) => tile(entry))}
                  </div>
                </section>
              ) : null}
              {groups.map((group) => (
                <section
                  className={styles.launcherGroup}
                  key={group.key}
                  aria-label={group.label}
                  data-find-area={group.key}
                  data-launcher-group={group.key}
                >
                  <h3>
                    <span className={styles.groupMark}>
                      <group.Icon size={16} aria-hidden="true" />
                    </span>
                    {group.label}
                  </h3>
                  <div className={styles.grid}>
                    {pagesIn(group).map((entry) => tile(entry))}
                  </div>
                </section>
              ))}
            </>
          )}
        </div>
      </div>
    </FindDialog>
  );
}
