"use client";

import { useSyncExternalStore } from "react";
import { useDesktopUiState } from "../shell/calm/desktop-ui";
import { DESKTOP_UI_ATTRIBUTE, DESKTOP_UI_MEDIA } from "../shell/shell-store";
import { late } from "../ui/late";
import type { ServerDashboard } from "./dashboard-seed";
import { DashboardView } from "./dashboard-view";
import css from "./home-pick.module.css";
import HomeLoading from "./loading";

/**
 * Which Home to draw (sx-uiux gate, 12 Dec 2026): the redesigned Home is the
 * phone's and the New layout's. A computer on the Classic layout (900 px and
 * wider) keeps Home exactly as v1.122.0 shipped it, from ./classic. Until the
 * width is known (the server and the first client paint) the new Home is
 * drawn but hidden on a Classic computer by home-pick.module.css, so a
 * computer never flashes the phone's Home.
 *
 * The Classic Home comes apart from the page (23 Dec 2026): a phone and a
 * computer on the New layout never download it.
 */
const ClassicHome = late(
  () => import("./classic/dashboard-view").then((home) => home.DashboardView),
  HomeLoading,
);

/** What the page's first script already found (shell-store.ts). */
const classicComputer = () =>
  typeof document !== "undefined" &&
  document.documentElement.getAttribute(DESKTOP_UI_ATTRIBUTE) === "classic" &&
  window.matchMedia?.(DESKTOP_UI_MEDIA).matches === true;

// There its code comes beside the page's own, not after it.
if (classicComputer()) void ClassicHome.load();

const noSubscribe = () => () => {};

export function HomePick({ initial }: { initial: ServerDashboard | null }) {
  const { wide, current } = useDesktopUiState();
  // False on the server and while hydrating, true from the first client render after.
  const known = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  if (known && wide && current !== "calm")
    return <ClassicHome initial={initial} />;
  return (
    <div className={css.pick} data-pending={known ? undefined : ""}>
      <DashboardView initial={initial} />
    </div>
  );
}
