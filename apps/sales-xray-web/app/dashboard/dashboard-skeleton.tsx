"use client";

import {
  DashboardBody,
  useDashboardTeam,
  useHomeOutline,
} from "./dashboard-body";
import { DeskWait } from "./desk-wait";
import { HomeFirst } from "./home-first";
import { HomeOutline } from "./home-outline";

/**
 * Home while its route loads: its own outline (home-outline.tsx), for who this
 * device saw last, a seller's until it has seen one. A Classic
 * computer keeps the shape of its own Home until that is here.
 */
export function DashboardSkeleton() {
  const team = useDashboardTeam();
  const outline = useHomeOutline();
  return (
    <HomeFirst classic={<DeskWait />}>
      <DashboardBody
        team={team}
        skeleton
        sales={<HomeOutline role={outline ?? "none"} />}
        salesRole={outline}
      />
    </HomeFirst>
  );
}
