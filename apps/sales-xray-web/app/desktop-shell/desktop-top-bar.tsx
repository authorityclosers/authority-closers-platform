// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import { ChevronRight, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, type RefObject } from "react";

import type { CalmOptions, CalmViewer } from "./route-map";
import { ScreenLink } from "../shell/screen-link";
import { activeNav, desktopGroups } from "./nav-catalog";
import styles from "./shell.module.css";

type Props = {
  pathname: string | null;
  fallbackTitle: string | null | undefined;
  viewer: CalmViewer;
  options: CalmOptions;
  mainRef: RefObject<HTMLElement | null>;
  onNew?: () => void;
  newOpen: boolean;
};

function Crumbs({
  pathname,
  fallbackTitle,
  viewer,
  options,
}: Omit<Props, "mainRef" | "onNew" | "newOpen">) {
  const query = useSearchParams()?.toString() ?? "";
  const { group, page, sub } = activeNav(
    desktopGroups(viewer, options),
    pathname,
    query,
  );
  const parent =
    sub || group?.key === "manage" || (group && page?.href !== group.main.href)
      ? group
      : null;
  const title =
    sub?.label ?? (parent ? page?.label : fallbackTitle) ?? page?.label;
  return (
    <nav className={styles.crumbs} aria-label="Breadcrumb">
      <ol>
        <li>
          {parent ? (
            <ScreenLink href={parent.main.href} prefetch={false}>
              {parent.label}
            </ScreenLink>
          ) : (
            "Sales X-Ray"
          )}
        </li>
        {title ? (
          <li>
            <ChevronRight size={14} aria-hidden="true" />
            <span aria-current="page">{title}</span>
          </li>
        ) : null}
      </ol>
    </nav>
  );
}

export function DesktopTopBar({ mainRef, onNew, newOpen, ...crumbs }: Props) {
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const main = mainRef.current;
    const header = bar.current;
    if (!main || !header) return;
    const onScroll = (event: Event) => {
      const target =
        event.target === document ? document.scrollingElement : event.target;
      if (!(target instanceof Element) || !target.contains(main)) return;
      header.toggleAttribute("data-scrolled", target.scrollTop > 0);
    };
    header.toggleAttribute("data-scrolled", main.scrollTop > 0);
    document.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () =>
      document.removeEventListener("scroll", onScroll, { capture: true });
  }, [mainRef, crumbs.pathname]);

  return (
    <header className={styles.topBar} ref={bar} data-shell-topbar="">
      <Suspense
        fallback={<span className={styles.crumbs}>{crumbs.fallbackTitle}</span>}
      >
        <Crumbs {...crumbs} />
      </Suspense>
      <div className={styles.topBarCenter} data-shell-toolbar />
      <div className={styles.topBarRight} data-shell-actions="">
        {onNew ? (
          <button
            type="button"
            className={styles.newButton}
            onClick={onNew}
            data-primary=""
            aria-haspopup="dialog"
            aria-expanded={newOpen}
          >
            <Plus size={15} aria-hidden="true" />
            New
          </button>
        ) : null}
      </div>
    </header>
  );
}
