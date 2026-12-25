"use client";

import { DESKTOP_UI_ATTRIBUTE, DESKTOP_UI_MEDIA } from "../shell/shell-store";
import { late } from "../ui/late";
import type { ServerDashboard } from "./dashboard-seed";
import { DashboardView } from "./dashboard-view";
import { HeroHomeOn } from "./hero-outline";
import { HomeFirst } from "./home-first";
import HomeLoading from "./loading";

/**
 * Which Home to draw (sx-uiux gate, 12 Dec 2026): the redesigned Home is the
 * phone's and the New layout's. A computer on the Classic layout (900 px and
 * wider) keeps Home exactly as v1.122.0 shipped it, from ./classic. Until the
 * width is known (the server and the first client paint) a computer shows
 * neither but the page's shape (home-first.tsx), so it never flashes the
 * phone's Home.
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

export function HomePick({ initial }: { initial: ServerDashboard | null }) {
  return (
    <HomeFirst classic={<ClassicHome initial={initial} />}>
      <HeroHomeOn.Provider value={true}>
        <DashboardView initial={initial} />
      </HeroHomeOn.Provider>
    </HomeFirst>
  );
}
