"use client";

import { useSyncExternalStore } from "react";
import { useDesktopUiState } from "../shell/calm/desktop-ui";
import { DashboardView as ClassicDashboardView } from "./classic/dashboard-view";
import type { ServerDashboard } from "./dashboard-seed";
import { DashboardView } from "./dashboard-view";
import css from "./home-pick.module.css";

/**
 * Which Home to draw (sx-uiux gate, 12 Dec 2026): the redesigned Home is the
 * phone's and the New layout's. A computer on the Classic layout (900 px and
 * wider) keeps Home exactly as v1.122.0 shipped it, from ./classic. Until the
 * width is known (the server and the first client paint) the new Home is
 * drawn but hidden on a Classic computer by home-pick.module.css, so a
 * computer never flashes the phone's Home.
 */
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
    return <ClassicDashboardView initial={initial} />;
  return (
    <div className={css.pick} data-pending={known ? undefined : ""}>
      <DashboardView initial={initial} />
    </div>
  );
}
