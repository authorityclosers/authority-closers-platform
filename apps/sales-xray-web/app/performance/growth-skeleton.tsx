"use client";

import { PerformanceSkeleton } from "./performance-page";

/**
 * Growth while its page is on the way: its own outline under its own name,
 * never another page's title (robot 2ac64000, 3 Nov 2026: "New analysis" on
 * two lines, then "Growth" on one, moved the page).
 */
export function GrowthSkeleton() {
  return <PerformanceSkeleton title="Growth" visual />;
}
